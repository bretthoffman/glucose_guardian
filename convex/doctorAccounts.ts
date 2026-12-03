import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { caregiverTitle } from "./schema";
import { DOCTOR_AUTH_CONFIG } from "./doctorAuth/config";
import { lockRemainingMs, noteFailure, type ThrottleEntry } from "./doctorAuth/internal";
import { requireDoctorApiSecret } from "./doctorAuth/secret";

export { requireDoctorApiSecret };

export function normalizeAccessCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
}

export async function getActiveLink(
  ctx: QueryCtx | MutationCtx,
  doctorId: Id<"doctorAccounts">,
  accessCode: string,
) {
  const link = await ctx.db
    .query("doctorPatientLinks")
    .withIndex("by_doctorId_accessCode", (q) =>
      q.eq("doctorId", doctorId).eq("accessCode", accessCode),
    )
    .unique();
  if (!link || link.revokedAt != null) return null;
  return link;
}

export async function findPatientProfileByDoctorCode(ctx: QueryCtx | MutationCtx, code: string) {
  const row = await ctx.db
    .query("patientProfiles")
    .withIndex("by_doctorCode", (q) => q.eq("doctorCode", code))
    .first();
  if (!row?.doctorCode) return null;
  if (normalizeAccessCode(row.doctorCode) !== code) return null;
  return row;
}

/**
 * Pre-scrypt password check. Superseded by doctorAuthActions.login (scrypt, attempt limits); kept
 * only as the api-server's fallback while that rolls out, and it never matches an account that has
 * been upgraded. Remove once every environment runs the new action.
 */
export const login = query({
  args: {
    serverSecret: v.string(),
    email: v.string(),
    passwordHash: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const email = args.email.trim().toLowerCase();
    const account = await ctx.db
      .query("doctorAccounts")
      .withIndex("by_email", (q) => q.eq("email", email))
      .unique();
    if (!account || account.passwordHash !== args.passwordHash) {
      return null;
    }
    return {
      doctorId: account._id,
      email: account.email,
      displayName: account.displayName,
      title: account.title,
      firstName: account.firstName,
      lastName: account.lastName,
      specialty: account.specialty,
      photoDataUri: account.photoDataUri,
      institution: account.institution,
      hasPin: !!account.pinHash,
    };
  },
});

export const getById = query({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const account = await ctx.db.get(args.doctorId);
    if (!account) return null;
    return {
      doctorId: account._id,
      email: account.email,
      displayName: account.displayName,
      title: account.title,
      firstName: account.firstName,
      lastName: account.lastName,
      specialty: account.specialty,
      photoDataUri: account.photoDataUri,
      institution: account.institution,
      hasPin: !!account.pinHash,
    };
  },
});

/**
 * Update the signed-in doctor's own profile from the portal. Only the fields provided are changed
 * (all optional). Changing `email` re-checks uniqueness. Passing an empty string for an optional
 * field clears it (e.g. remove the photo). Returns the fresh profile so the portal can rehydrate.
 */
export const updateProfile = mutation({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
    displayName: v.optional(v.string()),
    title: v.optional(v.string()),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    specialty: v.optional(v.string()),
    email: v.optional(v.string()),
    photoDataUri: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const account = await ctx.db.get(args.doctorId);
    if (!account) throw new Error("Doctor not found");

    const patch: Record<string, unknown> = { updatedAt: Date.now() };
    if (args.displayName !== undefined && args.displayName.trim()) {
      patch.displayName = args.displayName.trim();
    }
    if (args.title !== undefined) patch.title = args.title.trim() || undefined;
    if (args.firstName !== undefined) patch.firstName = args.firstName.trim() || undefined;
    if (args.lastName !== undefined) patch.lastName = args.lastName.trim() || undefined;
    if (args.specialty !== undefined) patch.specialty = args.specialty.trim() || undefined;
    if (args.photoDataUri !== undefined) patch.photoDataUri = args.photoDataUri || undefined;
    if (args.email !== undefined) {
      const email = args.email.trim().toLowerCase();
      if (email && email !== account.email) {
        const existing = await ctx.db
          .query("doctorAccounts")
          .withIndex("by_email", (q) => q.eq("email", email))
          .unique();
        if (existing && existing._id !== account._id) {
          throw new Error("Email already registered");
        }
        patch.email = email;
      }
    }

    await ctx.db.patch(args.doctorId, patch);
    const updated = (await ctx.db.get(args.doctorId))!;
    return {
      doctorId: updated._id,
      email: updated.email,
      displayName: updated.displayName,
      title: updated.title,
      firstName: updated.firstName,
      lastName: updated.lastName,
      specialty: updated.specialty,
      photoDataUri: updated.photoDataUri,
      institution: updated.institution,
      hasPin: !!updated.pinHash,
    };
  },
});

/**
 * Set (or replace) the account-level portal PIN. `pinHash` is a client-computed hash of the
 * doctor's 4-digit PIN — the raw PIN never leaves the browser. Once set, the PIN follows the
 * account to any device the doctor signs in from.
 */
export const setPin = mutation({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
    pinHash: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const account = await ctx.db.get(args.doctorId);
    if (!account) throw new Error("Doctor not found");
    const now = Date.now();
    await ctx.db.patch(args.doctorId, {
      pinHash: args.pinHash,
      pinUpdatedAt: now,
      updatedAt: now,
    });
    return { ok: true as const };
  },
});

/**
 * Verify a submitted PIN hash against the account's stored hash. Returns `hasPin: false` when the
 * account has never set one (so the portal can route to the set-PIN step instead of failing).
 */
export const verifyPin = query({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
    pinHash: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const account = await ctx.db.get(args.doctorId);
    if (!account?.pinHash) {
      return { valid: false as const, hasPin: false as const };
    }
    return { valid: account.pinHash === args.pinHash, hasPin: true as const };
  },
});

export const createSession = mutation({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
    tokenHash: v.string(),
    expiresAt: v.number(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const account = await ctx.db.get(args.doctorId);
    if (!account) throw new Error("Doctor not found");
    await ctx.db.insert("doctorSessions", {
      doctorId: args.doctorId,
      tokenHash: args.tokenHash,
      expiresAt: args.expiresAt,
      createdAt: Date.now(),
    });
    return { ok: true as const };
  },
});

export const validateSession = query({
  args: {
    serverSecret: v.string(),
    tokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const session = await ctx.db
      .query("doctorSessions")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.tokenHash))
      .unique();
    const now = Date.now();
    if (
      !session ||
      session.expiresAt < now ||
      now - session.createdAt > DOCTOR_AUTH_CONFIG.SESSION_MAX_AGE_MS
    ) {
      return null;
    }
    return { doctorId: session.doctorId };
  },
});

export const revokeSession = mutation({
  args: {
    serverSecret: v.string(),
    tokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const session = await ctx.db
      .query("doctorSessions")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.tokenHash))
      .unique();
    if (session) {
      await ctx.db.delete(session._id);
    }
    return { ok: true as const };
  },
});

/** Dexcom numeric trend codes → the string labels the portal renders. */
const TREND_BY_CODE: Record<number, string> = {
  1: "DoubleUp",
  2: "SingleUp",
  3: "FortyFiveUp",
  4: "Flat",
  5: "FortyFiveDown",
  6: "SingleDown",
  7: "DoubleDown",
};

/**
 * Full CGM history for a linked patient over a time range, read from the durable
 * `patientGlucoseReadings` store (not the ~300-reading sync snapshot). Powers the portal's
 * treatment before/after trend comparison with real multi-day windows. The api-server verifies
 * the doctor↔patient link before calling; this only re-resolves the access code to a user.
 */
export const getGlucoseHistory = query({
  args: {
    serverSecret: v.string(),
    accessCode: v.string(),
    fromTimestamp: v.string(),
    toTimestamp: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const code = normalizeAccessCode(args.accessCode);
    const profile = await findPatientProfileByDoctorCode(ctx, code);
    if (!profile) return { readings: [] };
    return await glucoseHistoryForUser(ctx, profile.userId, args.fromTimestamp, args.toTimestamp);
  },
});

/** A patient's durable CGM readings in [from, to], shaped for the portal (also used by portalTrial). */
export async function glucoseHistoryForUser(ctx: QueryCtx | MutationCtx, userId: Id<"users">, fromTimestamp: string, toTimestamp: string) {
  // ISO-8601 strings compare lexicographically, so a string range over the index is correct.
  const rows = await ctx.db
    .query("patientGlucoseReadings")
    .withIndex("by_user_time", (q) => q.eq("userId", userId).gte("timestamp", fromTimestamp).lte("timestamp", toTimestamp))
    .take(5000);
  const readings = rows.map((r) => ({
    value: r.glucose,
    trend: typeof r.dexcomTrend === "string" ? r.dexcomTrend : (TREND_BY_CODE[r.dexcomTrend ?? 4] ?? "Flat"),
    timestamp: r.timestamp,
  }));
  return { readings };
}

/** Newest entries kept per log type per call — about a year of heavy logging. */
const CARE_LOG_MAX = 2000;

/**
 * Full food + insulin history for a linked patient over a time range, read from the Care Circle
 * log store (`careFoodLogs` / `careInsulinLogs`) that every circle member writes to — not the sync
 * snapshot, which only carries the phone's newest 100 entries of each. Entries are shaped like the
 * snapshot's (`id` is the device `clientId`, the same id the snapshot uses) so callers can merge
 * the two without duplicates. Newest first, capped at CARE_LOG_MAX per type. Same trust model as
 * getGlucoseHistory: the api-server verifies the doctor↔patient link before calling.
 */
export const getCareLogs = query({
  args: {
    serverSecret: v.string(),
    accessCode: v.string(),
    fromTimestamp: v.string(),
    toTimestamp: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const code = normalizeAccessCode(args.accessCode);
    const profile = await findPatientProfileByDoctorCode(ctx, code);
    if (!profile) return { food: [], insulin: [], medicine: [] };
    return await careLogsForUser(ctx, profile.userId, args.fromTimestamp, args.toTimestamp);
  },
});

/** A patient's food + insulin logs in [from, to], newest first, shaped for the portal (also portalTrial). */
export async function careLogsForUser(ctx: QueryCtx | MutationCtx, patientUserId: Id<"users">, fromTimestamp: string, toTimestamp: string) {
  const [foodRows, insulinRows, medicineRows] = await Promise.all([
    ctx.db
      .query("careFoodLogs")
      .withIndex("by_patient_time", (q) =>
        q
          .eq("patientUserId", patientUserId)
          .gte("timestamp", fromTimestamp)
          .lte("timestamp", toTimestamp),
      )
      .order("desc")
      .take(CARE_LOG_MAX),
    ctx.db
      .query("careInsulinLogs")
      .withIndex("by_patient_time", (q) =>
        q
          .eq("patientUserId", patientUserId)
          .gte("timestamp", fromTimestamp)
          .lte("timestamp", toTimestamp),
      )
      .order("desc")
      .take(CARE_LOG_MAX),
    ctx.db
      .query("careMedicineLogs")
      .withIndex("by_patient_time", (q) =>
        q
          .eq("patientUserId", patientUserId)
          .gte("timestamp", fromTimestamp)
          .lte("timestamp", toTimestamp),
      )
      .order("desc")
      .take(CARE_LOG_MAX),
  ]);

  // photoUri is a file on the logging device (useless off the phone) and authorCode is an access
  // credential — neither leaves the backend.
  const food = foodRows.map((r) => ({
    id: r.clientId,
    timestamp: r.timestamp,
    foodName: r.foodName,
    estimatedCarbs: r.estimatedCarbs,
    insulinUnits: r.insulinUnits,
    confidence: r.confidence,
    fromPhoto: r.fromPhoto,
    fatGrams: r.fatGrams,
    proteinGrams: r.proteinGrams,
    absorption: r.absorption,
    authorName: r.authorName,
    // The photo itself is fetched through the api-server (getFoodPhoto), never a public URL.
    hasPhoto: !!r.photoStorageId,
  }));
  const insulin = insulinRows.map((r) => ({
    id: r.clientId,
    timestamp: r.timestamp,
    units: r.units,
    type: r.type,
    note: r.note,
    foodLogId: r.foodLogId,
    insulinType: r.insulinType,
    recommendedUnits: r.recommendedUnits,
    manualOverride: r.manualOverride,
    authorName: r.authorName,
  }));
  // Medicine given (context for unexplained spikes). The NDC stays out: the portal shows names.
  const medicine = medicineRows.map((r) => ({
    id: r.clientId,
    timestamp: r.timestamp,
    name: r.name,
    detail: r.detail,
    amount: r.amount,
    reason: r.reason,
    authorName: r.authorName,
  }));
  return { food, insulin, medicine };
}

/**
 * The stored photo for one of a linked patient's meals. Storage URLs don't expire and work for
 * anyone who has one, so the api-server fetches it and streams the image to the portal — the URL
 * never reaches a browser. Null when the entry has no photo. The api-server verifies the
 * doctor↔patient link before calling.
 */
export const getFoodPhoto = query({
  args: { serverSecret: v.string(), accessCode: v.string(), clientId: v.string() },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const profile = await findPatientProfileByDoctorCode(ctx, normalizeAccessCode(args.accessCode));
    if (!profile) return null;
    const row = await ctx.db
      .query("careFoodLogs")
      .withIndex("by_patient_client", (q) => q.eq("patientUserId", profile.userId).eq("clientId", args.clientId))
      .first();
    if (!row?.photoStorageId) return null;
    const [url, file] = await Promise.all([
      ctx.storage.getUrl(row.photoStorageId),
      ctx.db.system.get(row.photoStorageId),
    ]);
    return url ? { url, contentType: file?.contentType ?? "image/jpeg" } : null;
  },
});

/**
 * A linked patient's server-side profile, shaped like the sync snapshot's `profile`. Linking only
 * needs the doctor code, so a patient whose phone hasn't pushed a doctor sync yet has no snapshot;
 * this lets the portal show their chart from server records instead of "no data". Exposes only the
 * fields the app already syncs to the doctor. The api-server verifies the link before calling.
 */
export const getPatientProfile = query({
  args: {
    serverSecret: v.string(),
    accessCode: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const row = await findPatientProfileByDoctorCode(ctx, normalizeAccessCode(args.accessCode));
    if (!row) return null;
    return patientProfileRecord(row);
  },
});

/** The fields of a profile the portal may show (also used by portalTrial). */
export function patientProfileRecord(row: Doc<"patientProfiles">) {
    const prefs = row.alertPreferences;
    return {
      profile: {
        childName: row.childName,
        parentName: row.parentName,
        diabetesType: row.diabetesType,
        dateOfBirth: row.dateOfBirth,
        weightLbs: row.weightLbs,
        doctorName: row.doctorName,
        insulinTypes: row.insulinTypes,
        carbRatio: row.carbRatio,
        targetGlucose: row.targetGlucose,
        correctionFactor: row.correctionFactor,
        doseSettingsByTime: row.doseSettingsByTime,
      },
      alertPreferences: prefs
        ? {
            lowThreshold: prefs.lowThreshold,
            highThreshold: prefs.highThreshold,
            urgentLowThreshold: prefs.urgentLowThreshold,
            urgentHighThreshold: prefs.urgentHighThreshold,
          }
        : undefined,
      updatedAt: row.updatedAt,
    };
}

/** Caregiver names match case- and spacing-insensitively ("holly " is "Holly"). */
export function caregiverKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

const CAREGIVER_TITLES_MAX = 50;

/** This doctor's labels for the people who log for the patient (see doctorPatientLinks). */
export const getCaregiverTitles = query({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
    accessCode: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const link = await getActiveLink(ctx, args.doctorId, normalizeAccessCode(args.accessCode));
    return { titles: link?.caregiverTitles ?? [] };
  },
});

/** Set (or, with no `title`, clear) this doctor's label for one caregiver name. */
export const setCaregiverTitle = mutation({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
    accessCode: v.string(),
    name: v.string(),
    title: v.optional(caregiverTitle),
    detail: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const link = await getActiveLink(ctx, args.doctorId, normalizeAccessCode(args.accessCode));
    if (!link) throw new Error("No access to this patient");
    const name = args.name.trim().replace(/\s+/g, " ").slice(0, 60);
    if (!name) throw new Error("Caregiver name required");

    const key = caregiverKey(name);
    const titles = (link.caregiverTitles ?? []).filter((t) => caregiverKey(t.name) !== key);
    if (args.title) {
      const detail = args.detail?.trim().slice(0, 60) || undefined;
      titles.push({ name, title: args.title, detail, updatedAt: Date.now() });
    }
    const next = titles.slice(-CAREGIVER_TITLES_MAX);
    await ctx.db.patch(link._id, { caregiverTitles: next });
    return { titles: next };
  },
});

export const assertCanAccess = query({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
    accessCode: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const code = normalizeAccessCode(args.accessCode);
    const link = await getActiveLink(ctx, args.doctorId, code);
    return { allowed: !!link, accessCode: code };
  },
});

/** "viewed" fires on every portal poll (30s), so collapse to one entry per 30 minutes. */
const ACCESS_LOG_DEDUPE_MS = 30 * 60 * 1000;

/** Record a doctor action on a patient for the compliance access log (deduped per action). */
export const logAccess = mutation({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
    accessCode: v.string(),
    action: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const code = normalizeAccessCode(args.accessCode);
    const last = await ctx.db
      .query("doctorAccessLogs")
      .withIndex("by_doctor_code_action", (q) =>
        q.eq("doctorId", args.doctorId).eq("accessCode", code).eq("action", args.action),
      )
      .order("desc")
      .first();
    if (last && Date.now() - last.createdAt < ACCESS_LOG_DEDUPE_MS) {
      return { logged: false as const };
    }
    await ctx.db.insert("doctorAccessLogs", {
      doctorId: args.doctorId,
      accessCode: code,
      action: args.action,
      createdAt: Date.now(),
    });
    return { logged: true as const };
  },
});

/** The patient's access log (latest first), with doctor names resolved for display. */
export const listAccessLog = query({
  args: {
    serverSecret: v.string(),
    accessCode: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const code = normalizeAccessCode(args.accessCode);
    const rows = await ctx.db
      .query("doctorAccessLogs")
      .withIndex("by_accessCode", (q) => q.eq("accessCode", code))
      .order("desc")
      .take(30);
    const entries = await Promise.all(
      rows.map(async (r) => {
        const doctor = await ctx.db.get(r.doctorId);
        return {
          action: r.action,
          at: r.createdAt,
          doctorName: doctor?.displayName ?? "Unknown doctor",
        };
      }),
    );
    return { entries };
  },
});

type LinkOutcome =
  | {
      ok: true;
      link: {
        linkId?: Id<"doctorPatientLinks">;
        accessCode: string;
        displayName: string;
        patientUserId: Id<"users">;
        linkedAt: number;
        alreadyLinked: boolean;
        hasData: boolean;
        syncedAt: string | null;
      };
    }
  | { ok: false; reason: "format" | "unknown" };

/** Link a doctor to the patient behind a doctor code (or report why not). */
async function linkByCode(
  ctx: MutationCtx,
  doctorId: Id<"doctorAccounts">,
  rawCode: string,
  now: number,
): Promise<LinkOutcome> {
  const code = normalizeAccessCode(rawCode);
  if (code.length !== 6) return { ok: false, reason: "format" };

  const profile = await findPatientProfileByDoctorCode(ctx, code);
  if (!profile) return { ok: false, reason: "unknown" };
  if (profile.caregiverCode && normalizeAccessCode(profile.caregiverCode) === code) {
    return { ok: false, reason: "unknown" };
  }

  const existing = await ctx.db
    .query("doctorPatientLinks")
    .withIndex("by_doctorId_accessCode", (q) => q.eq("doctorId", doctorId).eq("accessCode", code))
    .unique();

  if (existing) {
    const state = await ctx.db
      .query("doctorPortalState")
      .withIndex("by_accessCode", (q) => q.eq("accessCode", code))
      .unique();
    if (existing.revokedAt == null) {
      return {
        ok: true,
        link: {
          linkId: existing._id,
          accessCode: code,
          displayName: existing.displayName ?? profile.childName,
          patientUserId: existing.patientUserId ?? profile.userId,
          linkedAt: existing.linkedAt,
          alreadyLinked: true,
          hasData: !!state?.profile,
          syncedAt: state?.syncedAt ?? null,
        },
      };
    }
    await ctx.db.patch(existing._id, {
      revokedAt: undefined,
      linkedAt: now,
      displayName: profile.childName,
      patientUserId: profile.userId,
    });
  } else {
    await ctx.db.insert("doctorPatientLinks", {
      doctorId,
      accessCode: code,
      patientUserId: profile.userId,
      displayName: profile.childName,
      linkedAt: now,
    });
  }

  await ctx.db.insert("doctorAccessLogs", {
    doctorId,
    accessCode: code,
    action: "linked",
    createdAt: now,
  });

  const state = await ctx.db
    .query("doctorPortalState")
    .withIndex("by_accessCode", (q) => q.eq("accessCode", code))
    .unique();

  return {
    ok: true,
    link: {
      accessCode: code,
      displayName: profile.childName,
      patientUserId: profile.userId,
      linkedAt: now,
      alreadyLinked: false,
      hasData: !!state?.profile,
      syncedAt: state?.syncedAt ?? null,
    },
  };
}

/**
 * Pre-limit linking, kept only as the api-server's fallback while linkPatient rolls out.
 */
export const createLink = mutation({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
    accessCode: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const outcome = await linkByCode(ctx, args.doctorId, args.accessCode, Date.now());
    if (!outcome.ok) {
      throw new Error(
        outcome.reason === "format"
          ? "Access code must be 6 characters"
          : "Invalid or unknown patient access code",
      );
    }
    return outcome.link;
  },
});

/**
 * Link a doctor to a patient by the patient's doctor code, with attempt limits: wrong codes count
 * against the doctor (10 an hour) and the caller's IP (20), then lock linking for an hour — so
 * nobody can work through the code space. Failures are returned rather than thrown, so the count
 * is saved.
 */
export const linkPatient = mutation({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
    accessCode: v.string(),
    clientIp: v.optional(v.string()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<LinkOutcome | { ok: false; reason: "locked"; retryAfterMs: number }> => {
    requireDoctorApiSecret(args.serverSecret);
    const now = Date.now();
    const throttle: ThrottleEntry[] = [
      { key: `link:doctor:${args.doctorId}`, policy: "linkDoctor" },
      ...(args.clientIp ? [{ key: `link:ip:${args.clientIp}`, policy: "linkIp" as const }] : []),
    ];
    const retryAfterMs = await lockRemainingMs(
      ctx,
      throttle.map((t) => t.key),
      now,
    );
    if (retryAfterMs > 0) return { ok: false, reason: "locked", retryAfterMs };

    const outcome = await linkByCode(ctx, args.doctorId, args.accessCode, now);
    if (!outcome.ok) {
      for (const entry of throttle) await noteFailure(ctx, entry, now);
    }
    return outcome;
  },
});

export const listLinks = query({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const links = await ctx.db
      .query("doctorPatientLinks")
      .withIndex("by_doctorId", (q) => q.eq("doctorId", args.doctorId))
      .collect();

    const patients = await Promise.all(
      links
        .filter((link) => link.revokedAt == null)
        .map(async (link) => {
          const state = await ctx.db
            .query("doctorPortalState")
            .withIndex("by_accessCode", (q) => q.eq("accessCode", link.accessCode))
            .unique();
          return {
            accessCode: link.accessCode,
            displayName: link.displayName ?? state?.profile?.childName ?? null,
            patientUserId: link.patientUserId,
            linkedAt: link.linkedAt,
            hasData: !!state?.profile,
            syncedAt: state?.syncedAt ?? null,
          };
        }),
    );

    patients.sort((a, b) => b.linkedAt - a.linkedAt);
    return { patients };
  },
});

export const revokeLink = mutation({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
    accessCode: v.string(),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const code = normalizeAccessCode(args.accessCode);
    const link = await ctx.db
      .query("doctorPatientLinks")
      .withIndex("by_doctorId_accessCode", (q) =>
        q.eq("doctorId", args.doctorId).eq("accessCode", code),
      )
      .unique();
    if (!link) {
      throw new Error("Link not found");
    }
    if (link.revokedAt != null) {
      return { revoked: true as const };
    }
    await ctx.db.patch(link._id, { revokedAt: Date.now() });
    await ctx.db.insert("doctorAccessLogs", {
      doctorId: args.doctorId,
      accessCode: code,
      action: "unlinked",
      createdAt: Date.now(),
    });
    return { revoked: true as const };
  },
});
