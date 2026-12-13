/**
 * Convex-owned CGM ingestion — the authoritative, unattended path that keeps glucose flowing into
 * `patientGlucoseReadings` whether or not the patient app is open.
 *
 * This module is the THIN binding layer between Convex and the pure policy in `convex/cgm/*`:
 *   - work queue + health live in the `cgmSyncState` table,
 *   - scheduling/leasing/cursor/retry decisions come from `cgm/core` (pure, unit-tested),
 *   - provider protocol lives in `cgm/providers` (Dexcom + Libre adapters),
 *   - a single due-driven dispatcher (`runDueIngest`, the cron target) processes a bounded batch,
 *   - a client-callable `requestExpeditedSync` action runs the SAME path for one connection on
 *     foreground, so Convex is the single cursor/refresh authority (the mobile app no longer talks
 *     to the provider directly for ingestion).
 *
 * Credentials (incl. passwords) are read only by `internal*` functions and never returned to clients.
 */
import { internal } from "./_generated/api";
import { decryptCredential } from "./credentialCrypto";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { action, internalAction, internalMutation, internalQuery } from "./_generated/server";
import { v } from "convex/values";
import { normalizeCode } from "./carePlan";
import { careAccessAllowed, type CareAccess } from "./careSchedule";
import { ingestConfig, PROVIDER_LIMITS, RETRY_CONFIG } from "./cgm/config";
import {
  decideSchedule,
  runProviderSync,
  isIngestionSuccessCategory,
  type FailureCategory,
  type Provider,
  type ReadingRecord,
  type SyncOutcome,
} from "./cgm/core";
import {
  failureCategoryToDiagnostic,
  diagnosticMessageKey,
  reconnectRequiredForDiagnostic,
} from "./cgm/diagnostics";
import {
  makeDexcomAdapter,
  makeLibreAdapter,
  LIBRE_DEFAULT_BASE,
  type DexcomCreds,
  type DexcomSession,
  type LibreCreds,
  type LibreSession,
} from "./cgm/providers";

const providerValidator = v.union(v.literal("dexcom"), v.literal("libre"));

const glucoseEntryPayload = v.object({
  glucose: v.number(),
  timestamp: v.string(),
  anomaly: v.object({ warning: v.boolean(), message: v.optional(v.string()) }),
  dexcomTrend: v.optional(v.union(v.number(), v.string())),
});

/* ============================ work-queue queries ============================ */

/** Stable shard bucket for a connection (djb2). Deterministic so a connection always lands in the same shard. */
export function shardOf(userId: string, provider: string, shardCount: number): number {
  if (shardCount <= 1) return 0;
  const s = `${userId}:${provider}`;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h % shardCount;
}

/**
 * INTERNAL: due connections (oldest-due first → fair), bounded by `limit`.
 * With `shardCount > 1` the candidate window widens to `limit × shardCount` and only this shard's
 * bucket is kept, so N sharded crons together service N × batchLimit distinct connections a minute
 * (filtering a `limit`-sized window would make every shard fight over the same head of the queue).
 */
export const listDueState = internalQuery({
  args: {
    now: v.number(),
    limit: v.number(),
    shard: v.optional(v.number()),
    shardCount: v.optional(v.number()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<Array<{ userId: Id<"users">; provider: Provider; nextEligibleAt: number }>> => {
    const shardCount = Math.max(1, args.shardCount ?? 1);
    const shard = Math.min(Math.max(0, args.shard ?? 0), shardCount - 1);
    const rows = await ctx.db
      .query("cgmSyncState")
      .withIndex("by_due", (q) => q.lte("nextEligibleAt", args.now))
      .order("asc")
      .take(args.limit * shardCount);
    return rows
      .filter((r) => shardOf(r.userId, r.provider, shardCount) === shard)
      .slice(0, args.limit)
      .map((r) => ({ userId: r.userId, provider: r.provider, nextEligibleAt: r.nextEligibleAt }));
  },
});

type CredsAndSession =
  | { provider: "dexcom"; creds: DexcomCreds | null; session: DexcomSession | null }
  | { provider: "libre"; creds: LibreCreds | null; session: LibreSession | null };

/** INTERNAL: credentials (incl. password) + current session for one connection. Server-only. */
export const getCredsAndSession = internalQuery({
  args: { userId: v.id("users"), provider: providerValidator },
  handler: async (ctx, args): Promise<CredsAndSession> => {
    const conn = await ctx.db
      .query("patientCgmConnections")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();

    if (args.provider === "dexcom") {
      const c = await ctx.db
        .query("patientDexcomCredentials")
        .withIndex("by_userId", (q) => q.eq("userId", args.userId))
        .unique();
      const creds: DexcomCreds | null = c
        ? { username: c.dexcomUsername, password: await decryptCredential(c.dexcomPassword), outsideUS: c.outsideUS }
        : null;
      const session: DexcomSession | null =
        conn?.type === "dexcom" && conn.sessionId
          ? { sessionId: conn.sessionId, outsideUS: c?.outsideUS ?? conn.outsideUS ?? false }
          : null;
      return { provider: "dexcom", creds, session };
    }

    const c = await ctx.db
      .query("patientLibreCredentials")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    const creds: LibreCreds | null = c
      ? { email: c.libreEmail, password: await decryptCredential(c.librePassword), apiBase: c.libreApiBase }
      : null;
    // A Libre session is only reusable with its Account-Id (required on every data call since
    // LibreLinkUp 4.16). The app saves the token at connect time without it, so such a session is
    // skipped and the server signs in fresh, which stores the Account-Id for every later run.
    const session: LibreSession | null =
      conn?.type === "libre" && conn.token && conn.libreAccountId
        ? {
            token: conn.token,
            apiBase: conn.libreApiBase ?? c?.libreApiBase ?? LIBRE_DEFAULT_BASE,
            accountId: conn.libreAccountId,
          }
        : null;
    return { provider: "libre", creds, session };
  },
});

/** INTERNAL: latest readings (ascending) for returning canonical history to the mobile client. */
export const recentReadings = internalQuery({
  args: { userId: v.id("users"), limit: v.number() },
  handler: async (ctx, args) => {
    const lim = Math.min(Math.max(args.limit, 1), 500);
    const rows = await ctx.db
      .query("patientGlucoseReadings")
      .withIndex("by_user_time", (q) => q.eq("userId", args.userId))
      .order("desc")
      .take(lim);
    const mapped = rows.map((r) => ({
      glucose: r.glucose,
      timestamp: r.timestamp,
      anomaly: r.anomaly,
      dexcomTrend: r.dexcomTrend,
    }));
    mapped.reverse();
    return mapped;
  },
});

/**
 * INTERNAL: resolve the caller (Clerk subject preferred, legacy creds as fallback) and return their
 * id + connected provider. Called by ACTIONS, which have no `ctx.db` — they read `ctx.auth`
 * themselves and pass the subject down. `userId` is a plain string + `normalizeId` on purpose: a
 * stale id cached from another deployment must resolve to "unauthorized", not a validator crash
 * (that exact crash was the red-screen in the first prod smoke test).
 */
export const authConnection = internalQuery({
  args: {
    userId: v.optional(v.string()),
    passwordHash: v.optional(v.string()),
    clerkSubject: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ userId: Id<"users">; provider: Provider | null } | null> => {
    let user = null;
    if (args.clerkSubject) {
      user = await ctx.db
        .query("users")
        .withIndex("by_clerkId", (q) => q.eq("clerkId", args.clerkSubject))
        .unique();
    }
    if (!user && args.userId && args.passwordHash) {
      const id = ctx.db.normalizeId("users", args.userId);
      if (id) {
        const candidate = await ctx.db.get(id);
        if (candidate && candidate.passwordHash === args.passwordHash) user = candidate;
      }
    }
    if (!user) return null;
    const conn = await ctx.db
      .query("patientCgmConnections")
      .withIndex("by_userId", (q) => q.eq("userId", user._id))
      .unique();
    return { userId: user._id, provider: conn?.type ?? null };
  },
});

/**
 * INTERNAL: the CGM connection a VIEWER is watching, so their phone can ask for a fresh pull too:
 * - an active caregiver / kid access code (or a nurse account viewing by that code) that may see
 *   readings right now (its schedule window), or
 * - a signed-in co-guardian, through their active care link.
 * Returns the PATIENT's id + provider. The viewer never gets the credentials, only the readings
 * (through their own subscription), so nothing new is exposed.
 */
export const viewerConnection = internalQuery({
  args: {
    code: v.optional(v.string()),
    userId: v.optional(v.string()),
    passwordHash: v.optional(v.string()),
    clerkSubject: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ userId: Id<"users">; provider: Provider | null } | null> => {
    let patientUserId: Id<"users"> | null = null;
    if (args.code) {
      const code = normalizeCode(args.code);
      if (code.length !== 8) return null;
      const row = await ctx.db
        .query("careAccessCodes")
        .withIndex("by_code", (q) => q.eq("code", code))
        .first();
      if (!row || row.status !== "active" || !row.permissions.viewReadings) return null;
      if (!careAccessAllowed(row.access as CareAccess, Date.now())) return null;
      patientUserId = row.patientUserId;
    } else {
      let user = null;
      if (args.clerkSubject) {
        user = await ctx.db
          .query("users")
          .withIndex("by_clerkId", (q) => q.eq("clerkId", args.clerkSubject))
          .unique();
      }
      if (!user && args.userId && args.passwordHash) {
        const id = ctx.db.normalizeId("users", args.userId);
        if (id) {
          const candidate = await ctx.db.get(id);
          if (candidate && candidate.passwordHash === args.passwordHash) user = candidate;
        }
      }
      if (!user) return null;
      const link = await ctx.db
        .query("careLinks")
        .withIndex("by_member", (q) => q.eq("memberUserId", user._id).eq("status", "active"))
        .first();
      if (!link) return null;
      patientUserId = link.patientUserId;
    }
    const conn = await ctx.db
      .query("patientCgmConnections")
      .withIndex("by_userId", (q) => q.eq("userId", patientUserId!))
      .unique();
    return { userId: patientUserId, provider: conn?.type ?? null };
  },
});

/* ============================ work-queue mutations =========================== */

/**
 * INTERNAL: seed `cgmSyncState` for pre-existing connections that predate this system. Bounded by
 * `limit` seeds per run. New/reconnecting connections are seeded on `patientCgm.replace`; this is the
 * transitional migration path for users who never re-open the app. Scans the (active-user-sized)
 * connections table — see the spec for the scale boundary.
 */
export const seedMissingState = internalMutation({
  args: { now: v.number(), limit: v.number() },
  handler: async (ctx, args): Promise<number> => {
    const connections = await ctx.db.query("patientCgmConnections").take(500);
    let seeded = 0;
    for (const conn of connections) {
      if (seeded >= args.limit) break;
      const existing = await ctx.db
        .query("cgmSyncState")
        .withIndex("by_user_provider", (q) => q.eq("userId", conn.userId).eq("provider", conn.type))
        .unique();
      if (existing) continue;
      await ctx.db.insert("cgmSyncState", {
        userId: conn.userId,
        provider: conn.type,
        consecutiveFailures: 0,
        status: "pending",
        nextEligibleAt: args.now,
        generation: 0,
        updatedAt: args.now,
      });
      seeded++;
    }
    return seeded;
  },
});

/** INTERNAL: ensure a state row exists for (user, provider); used by the expedited path. */
export const ensureState = internalMutation({
  args: { userId: v.id("users"), provider: providerValidator, now: v.number() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("cgmSyncState")
      .withIndex("by_user_provider", (q) => q.eq("userId", args.userId).eq("provider", args.provider))
      .unique();
    if (existing) return;
    await ctx.db.insert("cgmSyncState", {
      userId: args.userId,
      provider: args.provider,
      consecutiveFailures: 0,
      status: "pending",
      nextEligibleAt: args.now,
      generation: 0,
      updatedAt: args.now,
    });
  },
});

type ClaimResult =
  | {
      ok: true;
      generation: number;
      lastReadingTimestamp: string | null;
      lastBackfillAt: number | null;
      consecutiveFailures: number;
    }
  | { ok: false; reason: "no_state" | "leased" | "not_due" | "too_soon" };

/**
 * INTERNAL: atomically claim a connection for syncing. Convex mutations are serializable, so two
 * concurrent claims cannot both succeed — the second observes the unexpired lease and is denied.
 * `force` bypasses the due check (expedited foreground sync) but still respects an active lease and
 * the `minSinceAttemptMs` throttle, so repeated foreground events cannot hammer the provider.
 */
export const claimConnection = internalMutation({
  args: {
    userId: v.id("users"),
    provider: providerValidator,
    now: v.number(),
    leaseOwner: v.string(),
    leaseMs: v.number(),
    force: v.boolean(),
    minSinceAttemptMs: v.number(),
  },
  handler: async (ctx, args): Promise<ClaimResult> => {
    const row = await ctx.db
      .query("cgmSyncState")
      .withIndex("by_user_provider", (q) => q.eq("userId", args.userId).eq("provider", args.provider))
      .unique();
    if (!row) return { ok: false, reason: "no_state" };
    if (row.leaseExpiresAt && row.leaseExpiresAt > args.now) return { ok: false, reason: "leased" };
    if (!args.force && row.nextEligibleAt > args.now) return { ok: false, reason: "not_due" };
    if (
      args.minSinceAttemptMs > 0 &&
      row.lastAttemptAt &&
      args.now - row.lastAttemptAt < args.minSinceAttemptMs
    ) {
      return { ok: false, reason: "too_soon" };
    }
    await ctx.db.patch(row._id, {
      leaseOwner: args.leaseOwner,
      leaseExpiresAt: args.now + args.leaseMs,
      updatedAt: args.now,
    });
    return {
      ok: true,
      generation: row.generation,
      lastReadingTimestamp: row.lastReadingTimestamp ?? null,
      lastBackfillAt: row.lastBackfillAt ?? null,
      consecutiveFailures: row.consecutiveFailures,
    };
  },
});

/**
 * INTERNAL: persist a refreshed provider session back onto the connection row. The connection row is
 * the server-owned source of truth for the session; the mobile app no longer writes sessions except
 * on explicit user reconnect, so this cannot be clobbered by stale client state.
 */
export const updateDexcomSession = internalMutation({
  args: { userId: v.id("users"), sessionId: v.string(), outsideUS: v.boolean() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("patientCgmConnections")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    if (!existing || existing.type !== "dexcom") return;
    await ctx.db.patch(existing._id, {
      sessionId: args.sessionId,
      outsideUS: args.outsideUS,
      updatedAt: Date.now(),
    });
  },
});

export const updateLibreSession = internalMutation({
  args: { userId: v.id("users"), token: v.string(), libreApiBase: v.string(), libreAccountId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("patientCgmConnections")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    if (!existing || existing.type !== "libre") return;
    await ctx.db.patch(existing._id, {
      token: args.token,
      libreApiBase: args.libreApiBase,
      ...(args.libreAccountId ? { libreAccountId: args.libreAccountId } : {}),
      updatedAt: Date.now(),
    });
  },
});

/**
 * INTERNAL: insert readings, skipping timestamps that already exist (same dedupe as
 * `patientGlucose.upsertBatch`). `maxTimestamp` spans ALL provided entries (not just newly inserted),
 * because dedupe-skipped rows are already persisted — so the cursor can advance past them.
 */
export const insertReadings = internalMutation({
  args: { userId: v.id("users"), entries: v.array(glucoseEntryPayload) },
  handler: async (ctx, args): Promise<{ inserted: number; maxTimestamp: string | null }> => {
    let inserted = 0;
    let maxTimestamp: string | null = null;
    /** Newest reading actually inserted this run — the only one worth alerting on. */
    let newest: { glucose: number; timestamp: string; dexcomTrend?: number | string } | null = null;
    for (const e of args.entries.slice(0, 400)) {
      if (maxTimestamp === null || e.timestamp > maxTimestamp) maxTimestamp = e.timestamp;
      const existing = await ctx.db
        .query("patientGlucoseReadings")
        .withIndex("by_user_time", (q) => q.eq("userId", args.userId).eq("timestamp", e.timestamp))
        .unique();
      if (existing) continue;
      await ctx.db.insert("patientGlucoseReadings", {
        userId: args.userId,
        glucose: e.glucose,
        timestamp: e.timestamp,
        anomaly: e.anomaly,
        dexcomTrend: e.dexcomTrend,
      });
      inserted++;
      if (newest === null || e.timestamp > newest.timestamp) {
        newest = { glucose: e.glucose, timestamp: e.timestamp, dexcomTrend: e.dexcomTrend };
      }
    }

    // Server-side threshold check — this is what makes glucose alerts fire with the app CLOSED
    // (the in-app check in app/(tabs)/index.tsx only runs in the foreground). Only the newest new
    // reading is evaluated, so a backfill of old readings can't spray stale alerts, and alerts fire
    // on every fresh reading — no readings, no alerts. Skipped for readings older than STALE_ALERT_MS.
    if (newest && Date.now() - new Date(newest.timestamp).getTime() < STALE_ALERT_MS) {
      await ctx.scheduler.runAfter(0, internal.push.evaluateGlucoseForPush, {
        patientUserId: args.userId,
        value: newest.glucose,
        dexcomTrend: newest.dexcomTrend,
      });
    }
    return { inserted, maxTimestamp };
  },
});

/** A reading older than this is history, not an alertable event (e.g. a gap-recovery backfill). */
const STALE_ALERT_MS = 20 * 60_000;

/**
 * INTERNAL: commit the result of a sync and release the lease. Guarded by `leaseOwner` AND
 * `expectedGeneration`: a stale worker whose lease expired (and was reclaimed by another worker)
 * cannot overwrite the newer state. The generation is bumped on every committed write.
 */
export const completeSync = internalMutation({
  args: {
    userId: v.id("users"),
    provider: providerValidator,
    leaseOwner: v.string(),
    expectedGeneration: v.number(),
    now: v.number(),
    category: v.string(),
    status: v.union(
      v.literal("ok"),
      v.literal("pending"),
      v.literal("retrying"),
      v.literal("needs_reconnect"),
      v.literal("no_credentials"),
      v.literal("connected_no_data"),
      v.literal("no_shared_patient"),
    ),
    nextEligibleAt: v.number(),
    consecutiveFailures: v.number(),
    newCursor: v.optional(v.string()),
    advancedCursor: v.boolean(),
    unrecoverableGap: v.boolean(),
    didReconcile: v.boolean(),
    providerDiagnosticCategory: v.optional(v.string()),
    providerDiagnosticMessageKey: v.optional(v.string()),
    libreConnectionCount: v.optional(v.number()),
    reconnectRequired: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<{ applied: boolean; superseded?: boolean }> => {
    const row = await ctx.db
      .query("cgmSyncState")
      .withIndex("by_user_provider", (q) => q.eq("userId", args.userId).eq("provider", args.provider))
      .unique();
    if (!row) return { applied: false };
    if (row.leaseOwner !== args.leaseOwner || row.generation !== args.expectedGeneration) {
      return { applied: false, superseded: true };
    }

    const success = isIngestionSuccessCategory(args.category as FailureCategory);
    const patch: Record<string, unknown> = {
      status: args.status,
      consecutiveFailures: args.consecutiveFailures,
      nextEligibleAt: args.nextEligibleAt,
      lastAttemptAt: args.now,
      generation: row.generation + 1,
      leaseOwner: undefined,
      leaseExpiresAt: undefined,
      updatedAt: args.now,
    };
    if (args.providerDiagnosticCategory !== undefined) {
      patch.providerDiagnosticCategory = args.providerDiagnosticCategory;
      patch.providerDiagnosticMessageKey = args.providerDiagnosticMessageKey;
      patch.libreConnectionCount = args.libreConnectionCount;
      patch.reconnectRequired = args.reconnectRequired;
    }
    if (success) {
      patch.lastSuccessAt = args.now;
      patch.lastFailureCategory = undefined;
      patch.lastFailureAt = undefined;
      if (args.advancedCursor && args.newCursor) patch.lastReadingTimestamp = args.newCursor;
      if (args.didReconcile) patch.lastBackfillAt = args.now;
      patch.unrecoverableGap = args.unrecoverableGap;
    } else {
      patch.lastFailureCategory = args.category;
      patch.lastFailureAt = args.now;
    }
    await ctx.db.patch(row._id, patch);
    return { applied: true };
  },
});

/**
 * INTERNAL: record this run's health in `cgmIngestHealth` (one row per shard, overwritten — never
 * grows) and warn when active connections pass 60% of the capacity ceiling. The warn is the M1
 * "alert": it lands in the Convex logs, which both partners watch, long before freshness degrades.
 */
export const recordHealth = internalMutation({
  args: {
    shardKey: v.string(),
    now: v.number(),
    dueAtStart: v.number(),
    processed: v.number(),
    inserted: v.number(),
    failures: v.number(),
    queueLagMs: v.number(),
    /** Theoretical ceiling for the WHOLE system (shardCount × batchLimit × cadence). */
    ceiling: v.number(),
  },
  handler: async (ctx, args) => {
    // Bounded scan: at 1000+ connections this metric undercounts rather than blowing limits —
    // and utilization would read ≥100% long before then anyway.
    const states = await ctx.db.query("cgmSyncState").take(1000);
    const activeConnections = states.length;
    let maxSinceSuccessMs: number | undefined;
    for (const s of states) {
      if (s.lastSuccessAt != null) {
        const gap = args.now - s.lastSuccessAt;
        if (maxSinceSuccessMs === undefined || gap > maxSinceSuccessMs) maxSinceSuccessMs = gap;
      }
    }
    const utilizationPct = args.ceiling > 0 ? Math.round((activeConnections / args.ceiling) * 100) : 0;

    const existing = await ctx.db
      .query("cgmIngestHealth")
      .withIndex("by_shardKey", (q) => q.eq("shardKey", args.shardKey))
      .unique();
    const doc = {
      shardKey: args.shardKey,
      updatedAt: args.now,
      activeConnections,
      dueAtStart: args.dueAtStart,
      processed: args.processed,
      inserted: args.inserted,
      failures: args.failures,
      queueLagMs: args.queueLagMs,
      maxSinceSuccessMs,
      utilizationPct,
      ceiling: args.ceiling,
    };
    if (existing) await ctx.db.replace(existing._id, doc);
    else await ctx.db.insert("cgmIngestHealth", doc);

    if (utilizationPct >= 60) {
      console.warn(
        `[cgmIngest] capacity ${utilizationPct}% of ceiling (${activeConnections}/${args.ceiling} connections) — raise CGM_INGEST_BATCH_LIMIT or add a dispatcher shard (see convex/crons.ts)`,
      );
    }
    return { utilizationPct };
  },
});

/* =============================== orchestration =============================== */

function jitterMs(success: boolean): number {
  // Spread retries/cadence so many users don't stampede the provider at the same instant.
  return Math.floor(Math.random() * (success ? 30_000 : 60_000));
}

/**
 * Claim → sync (via the pure orchestrator + provider adapter) → complete, for ONE connection.
 * Returns what happened so the dispatcher / expedited action can aggregate. Never throws for normal
 * failure modes (they become a `FailureCategory`); only genuinely unexpected errors propagate.
 */
async function processConnection(
  ctx: ActionCtx,
  params: { userId: Id<"users">; provider: Provider; leaseOwner: string; now: number; force: boolean; minSinceAttemptMs: number },
): Promise<{ outcome: "skipped" | "ok" | "failed"; inserted: number; category: FailureCategory | "skipped" }> {
  const claim = await ctx.runMutation(internal.cgmIngest.claimConnection, {
    userId: params.userId,
    provider: params.provider,
    now: params.now,
    leaseOwner: params.leaseOwner,
    leaseMs: ingestConfig.leaseMs,
    force: params.force,
    minSinceAttemptMs: params.minSinceAttemptMs,
  });
  if (!claim.ok) return { outcome: "skipped", inserted: 0, category: "skipped" };

  const limits = PROVIDER_LIMITS[params.provider];
  const state = {
    lastReadingTimestamp: claim.lastReadingTimestamp,
    lastBackfillAt: claim.lastBackfillAt,
    consecutiveFailures: claim.consecutiveFailures,
  };

  let outcome: SyncOutcome;
  const target = await ctx.runQuery(internal.cgmIngest.getCredsAndSession, {
    userId: params.userId,
    provider: params.provider,
  });

  const persist = (entries: ReadingRecord[]) =>
    ctx.runMutation(internal.cgmIngest.insertReadings, { userId: params.userId, entries });

  if (target.provider === "dexcom") {
    const adapter = makeDexcomAdapter();
    outcome = await runProviderSync<DexcomCreds, DexcomSession>(
      { now: params.now, limits, state, creds: target.creds, session: target.session },
      {
        login: (c) => adapter.login(c),
        read: (s, plan) => adapter.read(s, plan),
        persistSession: async (s) => {
          await ctx.runMutation(internal.cgmIngest.updateDexcomSession, {
            userId: params.userId,
            sessionId: s.sessionId,
            outsideUS: s.outsideUS,
          });
        },
        persist,
      },
    );
  } else {
    const adapter = makeLibreAdapter();
    outcome = await runProviderSync<LibreCreds, LibreSession>(
      { now: params.now, limits, state, creds: target.creds, session: target.session },
      {
        login: (c) => adapter.login(c),
        read: async (s, plan) => {
          const r = await adapter.read(s, plan);
          // The sensor countdown rides along; it can never hold up or fail the readings.
          if (r.ok && r.sensorStartMs) {
            try {
              await ctx.runMutation(internal.sensor.recordLibreStart, { userId: params.userId, startedAt: r.sensorStartMs });
            } catch {
              /* best-effort */
            }
          }
          return r;
        },
        persistSession: async (s) => {
          await ctx.runMutation(internal.cgmIngest.updateLibreSession, {
            userId: params.userId,
            token: s.token,
            libreApiBase: s.apiBase,
            libreAccountId: s.accountId,
          });
        },
        persist,
      },
    );
  }

  const sched = decideSchedule({
    now: params.now,
    category: outcome.category,
    priorConsecutiveFailures: claim.consecutiveFailures,
    cadenceMinutes: limits.cadenceMinutes,
    retry: RETRY_CONFIG,
  });

  const diagnosticCategory = failureCategoryToDiagnostic(outcome.category, {
    inserted: outcome.inserted,
  });

  await ctx.runMutation(internal.cgmIngest.completeSync, {
    userId: params.userId,
    provider: params.provider,
    leaseOwner: params.leaseOwner,
    expectedGeneration: claim.generation,
    now: params.now,
    category: outcome.category,
    status: sched.status,
    nextEligibleAt: sched.nextEligibleAt + jitterMs(isIngestionSuccessCategory(outcome.category)),
    consecutiveFailures: sched.consecutiveFailures,
    newCursor: outcome.newCursor ?? undefined,
    advancedCursor: outcome.advancedCursor,
    unrecoverableGap: outcome.unrecoverableGap,
    didReconcile:
      outcome.reason === "reconcile" || outcome.reason === "initial" || outcome.reason === "catchup",
    providerDiagnosticCategory: diagnosticCategory,
    providerDiagnosticMessageKey: diagnosticMessageKey(diagnosticCategory),
    libreConnectionCount: params.provider === "libre" ? outcome.connectionCount : undefined,
    reconnectRequired: reconnectRequiredForDiagnostic(diagnosticCategory),
  });

  return {
    outcome: isIngestionSuccessCategory(outcome.category) ? "ok" : "failed",
    inserted: outcome.inserted,
    category: outcome.category,
  };
}

/* ============================== cron + expedited ============================= */

/**
 * INTERNAL (cron target): process a bounded batch of due connections. Overlapping runs are safe
 * because each connection is claimed under an expiring lease; a slow provider only ties up its own
 * lease, and one failing connection never aborts the batch (`Promise.allSettled`). Both providers
 * flow through this one dispatcher.
 */
export const runDueIngest = internalAction({
  // Optional sharding: a second cron line with { shard: 1, shardCount: 2 } doubles the ceiling
  // (each shard services its own stable hash bucket). The default single cron is shard 0 of 1.
  args: { shard: v.optional(v.number()), shardCount: v.optional(v.number()) },
  handler: async (ctx, args): Promise<{ processed: number; inserted: number; failures: number; seeded: number }> => {
    const now = Date.now();
    const shardCount = Math.max(1, args.shardCount ?? 1);
    const shard = Math.min(Math.max(0, args.shard ?? 0), shardCount - 1);
    // Seeding is idempotent and cheap; only shard 0 does it so N shards don't race the same scan.
    const seeded =
      shard === 0
        ? await ctx.runMutation(internal.cgmIngest.seedMissingState, {
            now,
            limit: ingestConfig.seedLimit,
          })
        : 0;
    const due = await ctx.runQuery(internal.cgmIngest.listDueState, {
      now,
      limit: ingestConfig.batchLimit,
      shard,
      shardCount,
    });
    const shardKey = `${shard}/${shardCount}`;
    const ceiling = shardCount * ingestConfig.batchLimit * 5; // 5 = per-connection cadence minutes on a 1-min cron
    const queueLagMs = due.length ? Math.max(0, now - Math.min(...due.map((d) => d.nextEligibleAt))) : 0;
    if (due.length === 0) {
      await ctx.runMutation(internal.cgmIngest.recordHealth, {
        shardKey, now, dueAtStart: 0, processed: 0, inserted: 0, failures: 0, queueLagMs: 0, ceiling,
      });
      return { processed: 0, inserted: 0, failures: 0, seeded };
    }

    const runId = `cron-${now}-${Math.floor(Math.random() * 1e9)}`;
    const concurrency = ingestConfig.concurrency;
    let processed = 0;
    let inserted = 0;
    let failures = 0;

    // Each provider runs in its own lane, side by side: Dexcom users never wait on a slow
    // LibreLinkUp (or the reverse). Within a lane, batches of `concurrency` exactly as before.
    const runLane = async (lane: typeof due, laneName: string) => {
      for (let i = 0; i < lane.length; i += concurrency) {
        const batch = lane.slice(i, i + concurrency);
        const results = await Promise.allSettled(
          batch.map((item, idx) =>
            processConnection(ctx, {
              userId: item.userId,
              provider: item.provider,
              leaseOwner: `${runId}:${laneName}:${i + idx}`,
              now: Date.now(),
              force: false,
              minSinceAttemptMs: 0,
            }),
          ),
        );
        for (const r of results) {
          processed++;
          if (r.status === "fulfilled") {
            inserted += r.value.inserted;
            if (r.value.outcome === "failed") failures++;
          } else {
            failures++;
            console.warn(`[cgmIngest] worker error: ${String(r.reason)}`);
          }
        }
      }
    };
    await Promise.all([
      runLane(due.filter((d) => d.provider === "dexcom"), "dexcom"),
      runLane(due.filter((d) => d.provider === "libre"), "libre"),
    ]);

    await ctx.runMutation(internal.cgmIngest.recordHealth, {
      shardKey, now, dueAtStart: due.length, processed, inserted, failures, queueLagMs, ceiling,
    });
    console.log(
      `[cgmIngest] due run: shard=${shardKey} processed=${processed} inserted=${inserted} failures=${failures} seeded=${seeded} queueLagMs=${queueLagMs}`,
    );
    return { processed, inserted, failures, seeded };
  },
});

/**
 * PUBLIC (client-callable): request an expedited canonical sync for the signed-in patient, then
 * return canonical recent history. This is the mobile foreground trigger — it runs the SAME claim +
 * adapter + persist path as the cron, so there is ONE cursor authority. The lease prevents collision
 * with the cron, and `minSinceAttemptMs` throttles repeated foreground events server-side so the app
 * cannot generate uncontrolled provider requests. Auth is by `userId` + `passwordHash`.
 */
export const requestExpeditedSync = action({
  // Identity: the Clerk token on the request (preferred) or legacy creds during the migration.
  // Plain strings so stale cached ids can never crash the validator.
  args: { userId: v.optional(v.string()), passwordHash: v.optional(v.string()) },
  handler: async (
    ctx,
    args,
  ): Promise<{
    status:
      | "ok"
      | "pending"
      | "retrying"
      | "needs_reconnect"
      | "no_credentials"
      | "connected_no_data"
      | "no_shared_patient"
      | "sharing_not_enabled"
      | "unauthorized"
      | "not_connected";
    diagnosticCategory: string;
    messageKey: string;
    reconnectRequired: boolean;
    inserted: number;
    readings: Array<{
      glucose: number;
      timestamp: string;
      anomaly: { warning: boolean; message?: string };
      dexcomTrend?: number | string;
    }>;
  }> => {
    const now = Date.now();
    const identity = await ctx.auth.getUserIdentity();
    const auth = await ctx.runQuery(internal.cgmIngest.authConnection, {
      clerkSubject: identity?.subject,
      userId: args.userId,
      passwordHash: args.passwordHash,
    });
    if (!auth) {
      return {
        status: "unauthorized",
        diagnosticCategory: "invalid_credentials",
        messageKey: diagnosticMessageKey("invalid_credentials"),
        reconnectRequired: true,
        inserted: 0,
        readings: [],
      };
    }
    if (!auth.provider) {
      return {
        status: "not_connected",
        diagnosticCategory: "no_credentials",
        messageKey: diagnosticMessageKey("no_credentials"),
        reconnectRequired: false,
        inserted: 0,
        readings: [],
      };
    }

    await ctx.runMutation(internal.cgmIngest.ensureState, { userId: auth.userId, provider: auth.provider, now });

    const result = await processConnection(ctx, {
      userId: auth.userId,
      provider: auth.provider,
      leaseOwner: `expedited-${now}-${Math.floor(Math.random() * 1e9)}`,
      now,
      force: true,
      minSinceAttemptMs: ingestConfig.expeditedMinIntervalMs,
    });

    const readings = await ctx.runQuery(internal.cgmIngest.recentReadings, { userId: auth.userId, limit: 300 });
    const diagnosticCategory = failureCategoryToDiagnostic(
      result.category === "skipped" ? "none" : result.category,
      { inserted: result.inserted },
    );
    const messageKey = diagnosticMessageKey(diagnosticCategory);
    const reconnectRequired = reconnectRequiredForDiagnostic(diagnosticCategory);

    let status:
      | "ok"
      | "pending"
      | "retrying"
      | "needs_reconnect"
      | "no_credentials"
      | "connected_no_data"
      | "no_shared_patient"
      | "sharing_not_enabled";
    if (result.category === "skipped" || result.category === "none") {
      status = "ok";
    } else if (result.category === "no_credentials") {
      status = "no_credentials";
    } else if (result.category === "sharing_not_enabled") {
      status = "sharing_not_enabled";
    } else if (result.category === "invalid_credentials") {
      status = "needs_reconnect";
    } else if (result.category === "connected_no_data") {
      status = "connected_no_data";
    } else if (result.category === "no_shared_patient") {
      status = "no_shared_patient";
    } else {
      status = "retrying";
    }

    return {
      status,
      diagnosticCategory,
      messageKey,
      reconnectRequired,
      inserted: result.inserted,
      readings,
    };
  },
});

/**
 * The viewer's version of requestExpeditedSync: a caregiver code, a nurse viewing by code, or a
 * co-guardian opening the app asks for a fresh pull of the PATIENT's CGM, so they see a new reading as
 * soon as the owner's phone would. Same claim + lease + `expeditedMinIntervalMs` throttle as the
 * owner's trigger (shared per connection), so extra phones never mean extra provider calls inside
 * that window. Readings reach the viewer through their own subscription; nothing is returned but a
 * status, and provider errors stay the owner's to see.
 */
export const requestExpeditedSyncForViewer = action({
  args: { code: v.optional(v.string()), userId: v.optional(v.string()), passwordHash: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ status: "ok" | "unauthorized" | "not_connected"; inserted: number }> => {
    const now = Date.now();
    const identity = args.code ? null : await ctx.auth.getUserIdentity();
    const conn = await ctx.runQuery(internal.cgmIngest.viewerConnection, {
      code: args.code,
      userId: args.userId,
      passwordHash: args.passwordHash,
      clerkSubject: identity?.subject,
    });
    if (!conn) return { status: "unauthorized", inserted: 0 };
    if (!conn.provider) return { status: "not_connected", inserted: 0 };
    await ctx.runMutation(internal.cgmIngest.ensureState, { userId: conn.userId, provider: conn.provider, now });
    const result = await processConnection(ctx, {
      userId: conn.userId,
      provider: conn.provider,
      leaseOwner: `viewer-${now}-${Math.floor(Math.random() * 1e9)}`,
      now,
      force: true,
      minSinceAttemptMs: ingestConfig.expeditedMinIntervalMs,
    });
    return { status: "ok", inserted: result.inserted };
  },
});
