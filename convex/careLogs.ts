/**
 * Care Circle shared log bucket (Phase 2) — the authored food/insulin log every circle member
 * writes to and every viewer reads. See CARE_CIRCLE_ROLES_AUDIT_01.md §2.6.
 *
 * Authorization mirrors careCircle.ts: a caller may write/read a patient's logs when they ARE the
 * patient (subject to kid-device restrictions in dependent mode), an active co-guardian with the
 * relevant grant + open schedule, or an external access code with the grant + open schedule.
 * `clientId` (the device-generated entry id) is the idempotency key so migration and retries never
 * duplicate.
 */
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import { legacyAuthArgs, requireUserCompat, userCompat } from "./identity";
import { careAccessAllowed, type CareAccess } from "./careSchedule";

const FOOD_CAP = 200;
const INSULIN_CAP = 500;
const FINGER_STICK_CAP = 300;
const MEDICINE_CAP = 300;
const PEN_CAP = 200;
/**
 * Per-insert prune window: the caps above hold each table near its cap, so reading `cap + slack`
 * bounds every prune instead of collecting the whole history (a circle-join copy can briefly push
 * past a cap; anything beyond the slack is swept up by the next inserts).
 */
const PRUNE_SLACK = 50;
/** Deletes per transaction for the clear-* mutations; the remainder continues via the scheduler. */
const CLEAR_CHUNK = 500;

const foodEntryPayload = v.object({
  clientId: v.string(),
  timestamp: v.string(),
  foodName: v.string(),
  estimatedCarbs: v.number(),
  insulinUnits: v.number(),
  confidence: v.union(v.literal("high"), v.literal("medium"), v.literal("low")),
  fromPhoto: v.boolean(),
  photoUri: v.optional(v.string()),
  // Optional nutrition context (AI photo/lookup analysis) — carbs-only entries stay valid.
  fatGrams: v.optional(v.number()),
  proteinGrams: v.optional(v.number()),
  absorption: v.optional(v.union(v.literal("fast"), v.literal("medium"), v.literal("slow"))),
});

const insulinEntryPayload = v.object({
  clientId: v.string(),
  timestamp: v.string(),
  units: v.number(),
  type: v.union(v.literal("bolus"), v.literal("correction"), v.literal("manual"), v.literal("basal")),
  note: v.optional(v.string()),
  foodLogId: v.optional(v.string()),
  insulinType: v.optional(v.string()),
  recommendedUnits: v.optional(v.number()),
  manualOverride: v.optional(v.boolean()),
});

const fingerStickReason = v.union(
  v.literal("seemed_off"),
  v.literal("symptoms"),
  v.literal("before_dosing"),
  v.literal("new_sensor"),
  v.literal("routine"),
);

/** A finger-stick (meter) check, plus the CGM reading the device matched to it at log time. */
const fingerStickEntryPayload = v.object({
  clientId: v.string(),
  timestamp: v.string(),
  glucose: v.number(),
  cgmGlucose: v.optional(v.number()),
  cgmTimestamp: v.optional(v.string()),
  cgmTrend: v.optional(v.string()),
  reason: v.optional(fingerStickReason),
  note: v.optional(v.string()),
});

/** Medicine given (Tylenol, a steroid, cough syrup): context for doctors, never dose math. */
const medicineEntryPayload = v.object({
  clientId: v.string(),
  timestamp: v.string(),
  name: v.string(),
  detail: v.optional(v.string()),
  amount: v.optional(v.string()),
  reason: v.optional(v.string()),
  source: v.optional(v.union(v.literal("barcode"), v.literal("label"), v.literal("typed"))),
  ndc: v.optional(v.string()),
});

/** Trims and caps every text field so a pasted essay can't bloat the log every viewer downloads. */
export function cleanMedicine(m: typeof medicineEntryPayload.type): typeof medicineEntryPayload.type {
  const name = m.name.trim().slice(0, 80);
  if (!name) throw new ConvexError("Enter the medicine's name");
  if (!Number.isFinite(Date.parse(m.timestamp))) throw new ConvexError("Pick a time");
  const detail = m.detail?.trim().slice(0, 120);
  const amount = m.amount?.trim().slice(0, 40);
  const reason = m.reason?.trim().slice(0, 120);
  const ndc = m.ndc?.replace(/[^0-9-]/g, "").slice(0, 14);
  return {
    clientId: m.clientId,
    timestamp: m.timestamp,
    name,
    ...(detail ? { detail } : {}),
    ...(amount ? { amount } : {}),
    ...(reason ? { reason } : {}),
    ...(m.source ? { source: m.source } : {}),
    ...(ndc ? { ndc } : {}),
  };
}

const penEndReason = v.union(
  v.literal("used_up"),
  v.literal("lost"),
  v.literal("damaged"),
  v.literal("temperature"),
  v.literal("reached_limit"),
  v.literal("other"),
);

/** An insulin pen in use (or ended). The whole pen is sent on every save — it is small and editable. */
const penForm = v.union(v.literal("pen"), v.literal("vial"));

const penPayload = v.object({
  clientId: v.string(),
  insulinLabel: v.string(),
  /** Pen or vial; missing = pen (every countdown from before vials). */
  form: v.optional(penForm),
  name: v.optional(v.string()),
  openedOn: v.string(),
  goodForDays: v.number(),
  endedOn: v.optional(v.string()),
  endReason: v.optional(penEndReason),
});

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Shape checks so a typo can't store a pen that breaks every device's countdown. */
function cleanPen(p: typeof penPayload.type): typeof penPayload.type {
  if (!LOCAL_DATE.test(p.openedOn)) throw new ConvexError("Opened date must be YYYY-MM-DD");
  if (p.endedOn != null && !LOCAL_DATE.test(p.endedOn)) throw new ConvexError("End date must be YYYY-MM-DD");
  if (!Number.isInteger(p.goodForDays) || p.goodForDays < 1 || p.goodForDays > 120) {
    throw new ConvexError("A pen is good for 1 to 120 days");
  }
  const insulinLabel = p.insulinLabel.trim().slice(0, 80);
  if (!insulinLabel) throw new ConvexError("Pick an insulin");
  const name = p.name?.trim().slice(0, 30);
  return {
    clientId: p.clientId,
    insulinLabel,
    ...(p.form ? { form: p.form } : {}),
    ...(name ? { name } : {}),
    openedOn: p.openedOn,
    goodForDays: p.goodForDays,
    ...(p.endedOn ? { endedOn: p.endedOn } : {}),
    ...(p.endReason ? { endReason: p.endReason } : {}),
  };
}

/** Meter range check: anything outside this is a typo, not a reading (most meters read 20–600). */
function assertMeterValue(glucose: number) {
  if (!Number.isFinite(glucose) || glucose < 20 || glucose > 600) {
    throw new ConvexError("Finger stick readings must be between 20 and 600 mg/dL");
  }
}

// ─── auth helpers (kept local; small + self-contained) ───────────────────────────────────────

function normalizeCareCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
}

async function patientDisplayName(ctx: QueryCtx | MutationCtx, patientUserId: Id<"users">): Promise<string> {
  const profile = await ctx.db
    .query("patientProfiles")
    .withIndex("by_userId", (q) => q.eq("userId", patientUserId))
    .unique();
  return profile?.childName?.trim() || "Patient";
}

/**
 * The name to credit a LOG to for an account holder (`userId`). This is the guardian's own name —
 * never the child they care for, because in a co-guardian circle every guardian shares one child
 * name, so crediting logs to the child makes every byline identical (the "everything says Bella"
 * bug). Resolution: the guardian's own name (`parentName`) → for an adult-managing-own account the
 * person's own name lives in `childName` → else the email handle. A parent account with no name yet
 * deliberately falls back to the email handle, NOT the child's name.
 */
async function guardianDisplayName(ctx: QueryCtx | MutationCtx, userId: Id<"users">): Promise<string> {
  const profile = await ctx.db
    .query("patientProfiles")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
  const parent = profile?.parentName?.trim();
  if (parent) return parent;
  // "Adult (myself)" and "caregiver" (nurse) accounts store the person's OWN name in childName —
  // there is no separate kid on those accounts.
  if (profile?.accountRole === "adult" || profile?.accountRole === "caregiver") {
    const own = profile.childName?.trim();
    if (own) return own;
  }
  const user = await ctx.db.get(userId);
  const handle = user?.email?.split("@")[0]?.trim();
  if (handle) return handle;
  // Legacy accounts with no role and no parent name — last resort only.
  return profile?.childName?.trim() || "Guardian";
}

export interface WriteAuth {
  authorUserId?: Id<"users">;
  /** Set for an ACCOUNTLESS code session — the only identity such a write has. */
  authorCode?: string;
  authorName: string;
}

/** Resolve whether `callerUserId` may WRITE logs to `patientUserId`, and under what byline. */
export async function resolveAccountWriteAuth(
  ctx: QueryCtx | MutationCtx,
  callerUserId: Id<"users">,
  patientUserId: Id<"users">,
): Promise<WriteAuth | null> {
  if (callerUserId === patientUserId) {
    const settings = await ctx.db
      .query("careSettings")
      .withIndex("by_patient", (q) => q.eq("patientUserId", patientUserId))
      .unique();
    // In dependent mode the kid's own device may log only if granted; otherwise the patient always may.
    if (settings?.dependentMode && !settings.devicePermissions.log) return null;
    // Credit to the guardian who logged, not the child (their own account IS the circle owner).
    return { authorUserId: callerUserId, authorName: await guardianDisplayName(ctx, callerUserId) };
  }
  const link = await ctx.db
    .query("careLinks")
    .withIndex("by_patient_member", (q) =>
      q.eq("patientUserId", patientUserId).eq("memberUserId", callerUserId),
    )
    .first();
  if (!link || link.status !== "active") return null;
  if (!link.permissions.log) return null;
  if (!careAccessAllowed(link.access as CareAccess, Date.now())) return null;
  // Derive the co-guardian's name live from their own profile (not the join-time link snapshot, which
  // goes stale if they set/change their name after joining).
  return { authorUserId: callerUserId, authorName: await guardianDisplayName(ctx, callerUserId) };
}

/** Resolve whether `callerUserId` may READ `patientUserId`'s logs. */
export async function resolveAccountReadAuth(
  ctx: QueryCtx,
  callerUserId: Id<"users">,
  patientUserId: Id<"users">,
): Promise<boolean> {
  if (callerUserId === patientUserId) return true;
  const link = await ctx.db
    .query("careLinks")
    .withIndex("by_patient_member", (q) =>
      q.eq("patientUserId", patientUserId).eq("memberUserId", callerUserId),
    )
    .first();
  if (!link || link.status !== "active") return false;
  if (!link.permissions.viewLogs) return false;
  return careAccessAllowed(link.access as CareAccess, Date.now());
}

async function resolveActiveAccessCode(ctx: QueryCtx | MutationCtx, rawCode: string) {
  const code = normalizeCareCode(rawCode);
  if (code.length !== 8) return null;
  const row = await ctx.db
    .query("careAccessCodes")
    .withIndex("by_code", (q) => q.eq("code", code))
    .first();
  return row && row.status === "active" ? row : null;
}

/**
 * The shared log bucket a caller's "my logs" resolve to: their circle owner's bucket when they are
 * an active co-guardian, else their own. This is what makes linked accounts ONE log pool — every
 * read and write a member's device aims at itself is redirected here, so the calculator, the Logs
 * tab, and chat context all see the same merged stream on every guardian's phone (including app
 * builds that predate the linking feature).
 */
export async function circleBucketFor(
  ctx: QueryCtx | MutationCtx,
  callerUserId: Id<"users">,
): Promise<Id<"users">> {
  const membership = await ctx.db
    .query("careLinks")
    .withIndex("by_member", (q) => q.eq("memberUserId", callerUserId).eq("status", "active"))
    .first();
  return membership?.patientUserId ?? callerUserId;
}

// ─── pruning ─────────────────────────────────────────────────────────────────────────────────

/** True while any food entry still points at this stored photo. */
async function photoInUse(ctx: MutationCtx, storageId: Id<"_storage">): Promise<boolean> {
  const row = await ctx.db
    .query("careFoodLogs")
    .withIndex("by_photo", (q) => q.eq("photoStorageId", storageId))
    .first();
  return row !== null;
}

/**
 * Remove a food entry, and its stored meal photo once no entry uses it any more. (copyBucketLogs
 * leaves the joiner's original rows in place, so a photo can be shared by the two copies.)
 */
async function deleteFoodRow(ctx: MutationCtx, row: Doc<"careFoodLogs">) {
  await ctx.db.delete(row._id);
  if (row.photoStorageId && !(await photoInUse(ctx, row.photoStorageId))) {
    await ctx.storage.delete(row.photoStorageId);
  }
}

async function pruneFood(ctx: MutationCtx, patientUserId: Id<"users">) {
  const rows = await ctx.db
    .query("careFoodLogs")
    .withIndex("by_patient_time", (q) => q.eq("patientUserId", patientUserId))
    .order("desc")
    .take(FOOD_CAP + PRUNE_SLACK);
  for (const row of rows.slice(FOOD_CAP)) await deleteFoodRow(ctx, row);
}

async function pruneInsulin(ctx: MutationCtx, patientUserId: Id<"users">) {
  const rows = await ctx.db
    .query("careInsulinLogs")
    .withIndex("by_patient_time", (q) => q.eq("patientUserId", patientUserId))
    .order("desc")
    .take(INSULIN_CAP + PRUNE_SLACK);
  for (const row of rows.slice(INSULIN_CAP)) await ctx.db.delete(row._id);
}

async function pruneFingerSticks(ctx: MutationCtx, patientUserId: Id<"users">) {
  const rows = await ctx.db
    .query("careFingerSticks")
    .withIndex("by_patient_time", (q) => q.eq("patientUserId", patientUserId))
    .order("desc")
    .take(FINGER_STICK_CAP + PRUNE_SLACK);
  for (const row of rows.slice(FINGER_STICK_CAP)) await ctx.db.delete(row._id);
}

async function pruneMedicine(ctx: MutationCtx, patientUserId: Id<"users">) {
  const rows = await ctx.db
    .query("careMedicineLogs")
    .withIndex("by_patient_time", (q) => q.eq("patientUserId", patientUserId))
    .order("desc")
    .take(MEDICINE_CAP + PRUNE_SLACK);
  for (const row of rows.slice(MEDICINE_CAP)) await ctx.db.delete(row._id);
}

async function prunePens(ctx: MutationCtx, patientUserId: Id<"users">) {
  const rows = await ctx.db
    .query("carePens")
    .withIndex("by_patient_opened", (q) => q.eq("patientUserId", patientUserId))
    .order("desc")
    .take(PEN_CAP + PRUNE_SLACK);
  // Only ENDED pens are ever pruned — an open pen is never dropped, however old.
  const ended = rows.filter((r) => r.endedOn != null);
  const keepEnded = Math.max(0, PEN_CAP - (rows.length - ended.length));
  for (const row of ended.slice(keepEnded)) await ctx.db.delete(row._id);
}

// ─── insert helpers (idempotent on clientId) ─────────────────────────────────────────────────

async function upsertFood(
  ctx: MutationCtx,
  patientUserId: Id<"users">,
  auth: WriteAuth,
  entry: typeof foodEntryPayload.type,
  /** Set when the write came from an access-code session, so that device isn't notified of its own log. */
  actorCode?: string,
) {
  const existing = await ctx.db
    .query("careFoodLogs")
    .withIndex("by_patient_client", (q) =>
      q.eq("patientUserId", patientUserId).eq("clientId", entry.clientId),
    )
    .first();
  if (existing) return; // idempotent — migration / retry safe
  await ctx.db.insert("careFoodLogs", {
    patientUserId,
    ...(auth.authorUserId ? { authorUserId: auth.authorUserId } : {}),
    ...(auth.authorCode ? { authorCode: auth.authorCode } : {}),
    authorName: auth.authorName,
    createdAt: Date.now(),
    ...entry,
  });
  await pruneFood(ctx, patientUserId);
  await notifyCircleOfLog(ctx, patientUserId, auth, actorCode, {
    kind: "food",
    carbs: entry.estimatedCarbs,
    foodName: entry.foodName,
  });
}

/**
 * Tell the rest of the circle someone logged something — the push that arrives with the app closed.
 * Scheduled (not awaited inline) so the write stays fast and a push failure can't fail the log. The
 * actor is excluded: you don't get notified about your own entry. Duplicate (idempotent) writes
 * return above, so a retry never re-notifies.
 */
async function notifyCircleOfLog(
  ctx: MutationCtx,
  patientUserId: Id<"users">,
  auth: WriteAuth,
  actorCode: string | undefined,
  detail: { kind: "food" | "insulin"; units?: number; carbs?: number; foodName?: string },
) {
  await ctx.scheduler.runAfter(0, internal.push.notifyCareLog, {
    patientUserId,
    authorName: auth.authorName,
    patientName: await patientDisplayName(ctx, patientUserId),
    excludeUserId: auth.authorUserId,
    excludeCode: actorCode,
    ...detail,
  });
}

async function upsertInsulin(
  ctx: MutationCtx,
  patientUserId: Id<"users">,
  auth: WriteAuth,
  entry: typeof insulinEntryPayload.type,
  actorCode?: string,
) {
  const existing = await ctx.db
    .query("careInsulinLogs")
    .withIndex("by_patient_client", (q) =>
      q.eq("patientUserId", patientUserId).eq("clientId", entry.clientId),
    )
    .first();
  if (existing) return;
  await ctx.db.insert("careInsulinLogs", {
    patientUserId,
    ...(auth.authorUserId ? { authorUserId: auth.authorUserId } : {}),
    ...(auth.authorCode ? { authorCode: auth.authorCode } : {}),
    authorName: auth.authorName,
    createdAt: Date.now(),
    ...entry,
  });
  await pruneInsulin(ctx, patientUserId);
  await notifyCircleOfLog(ctx, patientUserId, auth, actorCode, { kind: "insulin", units: entry.units });
}

/**
 * Finger sticks are idempotent on clientId like the other logs. No circle push: a finger stick is a
 * check, not a treatment, so it doesn't change anyone's dose math and isn't worth an interruption.
 */
async function upsertFingerStick(
  ctx: MutationCtx,
  patientUserId: Id<"users">,
  auth: WriteAuth,
  entry: typeof fingerStickEntryPayload.type,
) {
  assertMeterValue(entry.glucose);
  const existing = await ctx.db
    .query("careFingerSticks")
    .withIndex("by_patient_client", (q) =>
      q.eq("patientUserId", patientUserId).eq("clientId", entry.clientId),
    )
    .first();
  if (existing) return;
  await ctx.db.insert("careFingerSticks", {
    patientUserId,
    ...(auth.authorUserId ? { authorUserId: auth.authorUserId } : {}),
    ...(auth.authorCode ? { authorCode: auth.authorCode } : {}),
    authorName: auth.authorName,
    createdAt: Date.now(),
    ...entry,
  });
  await pruneFingerSticks(ctx, patientUserId);
}

/** Medicine is idempotent on clientId too. No circle push: it is context, not a treatment change. */
async function upsertMedicine(
  ctx: MutationCtx,
  patientUserId: Id<"users">,
  auth: WriteAuth,
  entry: typeof medicineEntryPayload.type,
) {
  const clean = cleanMedicine(entry);
  const existing = await ctx.db
    .query("careMedicineLogs")
    .withIndex("by_patient_client", (q) => q.eq("patientUserId", patientUserId).eq("clientId", clean.clientId))
    .first();
  if (existing) return;
  await ctx.db.insert("careMedicineLogs", {
    patientUserId,
    ...(auth.authorUserId ? { authorUserId: auth.authorUserId } : {}),
    ...(auth.authorCode ? { authorCode: auth.authorCode } : {}),
    authorName: auth.authorName,
    createdAt: Date.now(),
    ...clean,
  });
  await pruneMedicine(ctx, patientUserId);
}

/**
 * Pens are saved whole: a new clientId inserts, a known one is updated in place (edit / end). The
 * byline stays the person who started the pen. No circle push — reminders are local to each device.
 */
async function savePenRow(
  ctx: MutationCtx,
  patientUserId: Id<"users">,
  auth: WriteAuth,
  pen: typeof penPayload.type,
) {
  const clean = cleanPen(pen);
  const existing = await ctx.db
    .query("carePens")
    .withIndex("by_patient_client", (q) => q.eq("patientUserId", patientUserId).eq("clientId", clean.clientId))
    .first();
  const now = Date.now();
  if (existing) {
    await ctx.db.patch(existing._id, {
      insulinLabel: clean.insulinLabel,
      // Only when sent: an app version from before vials sends none, and must not turn a vial into a pen.
      ...(clean.form ? { form: clean.form } : {}),
      name: clean.name,
      openedOn: clean.openedOn,
      goodForDays: clean.goodForDays,
      endedOn: clean.endedOn,
      endReason: clean.endReason,
      updatedAt: now,
    });
    return;
  }
  await ctx.db.insert("carePens", {
    patientUserId,
    ...(auth.authorUserId ? { authorUserId: auth.authorUserId } : {}),
    ...(auth.authorCode ? { authorCode: auth.authorCode } : {}),
    authorName: auth.authorName,
    createdAt: now,
    updatedAt: now,
    ...clean,
  });
  await prunePens(ctx, patientUserId);
}

/**
 * Join-time backfill: copy every log in `fromPatientUserId`'s bucket into `toPatientUserId`'s
 * bucket so a joining co-guardian's pre-link history (yesterday's meals, last week's doses) is
 * visible to the whole circle. Idempotent via clientId — safe to run on rejoin. Entries the joiner
 * authored themselves take the circle byline (`selfAuthorName`, the link display name); entries
 * other people wrote into the joiner's old bucket keep their original byline. Prunes once at the
 * end (not per row) to stay well inside mutation read limits.
 */
export async function copyBucketLogs(
  ctx: MutationCtx,
  fromPatientUserId: Id<"users">,
  toPatientUserId: Id<"users">,
  selfAuthorName: string,
): Promise<void> {
  if (fromPatientUserId === toPatientUserId) return;
  const bylineFor = (row: { authorUserId?: Id<"users">; authorName: string }): WriteAuth =>
    row.authorUserId === fromPatientUserId || row.authorUserId === undefined
      ? { authorUserId: fromPatientUserId, authorName: selfAuthorName }
      : { authorUserId: row.authorUserId, authorName: row.authorName };

  const food = await ctx.db
    .query("careFoodLogs")
    .withIndex("by_patient_time", (q) => q.eq("patientUserId", fromPatientUserId))
    .order("desc")
    .take(FOOD_CAP);
  for (const row of food) {
    const existing = await ctx.db
      .query("careFoodLogs")
      .withIndex("by_patient_client", (q) =>
        q.eq("patientUserId", toPatientUserId).eq("clientId", row.clientId),
      )
      .first();
    if (existing) continue;
    const auth = bylineFor(row);
    await ctx.db.insert("careFoodLogs", {
      patientUserId: toPatientUserId,
      ...(auth.authorUserId ? { authorUserId: auth.authorUserId } : {}),
      authorName: auth.authorName,
      createdAt: row.createdAt,
      clientId: row.clientId,
      timestamp: row.timestamp,
      foodName: row.foodName,
      estimatedCarbs: row.estimatedCarbs,
      insulinUnits: row.insulinUnits,
      confidence: row.confidence,
      fromPhoto: row.fromPhoto,
      ...(row.photoUri != null ? { photoUri: row.photoUri } : {}),
      ...(row.photoStorageId != null ? { photoStorageId: row.photoStorageId } : {}),
      ...(row.fatGrams != null ? { fatGrams: row.fatGrams } : {}),
      ...(row.proteinGrams != null ? { proteinGrams: row.proteinGrams } : {}),
      ...(row.absorption != null ? { absorption: row.absorption } : {}),
    });
  }

  const insulin = await ctx.db
    .query("careInsulinLogs")
    .withIndex("by_patient_time", (q) => q.eq("patientUserId", fromPatientUserId))
    .order("desc")
    .take(INSULIN_CAP);
  for (const row of insulin) {
    const existing = await ctx.db
      .query("careInsulinLogs")
      .withIndex("by_patient_client", (q) =>
        q.eq("patientUserId", toPatientUserId).eq("clientId", row.clientId),
      )
      .first();
    if (existing) continue;
    const auth = bylineFor(row);
    await ctx.db.insert("careInsulinLogs", {
      patientUserId: toPatientUserId,
      ...(auth.authorUserId ? { authorUserId: auth.authorUserId } : {}),
      authorName: auth.authorName,
      createdAt: row.createdAt,
      clientId: row.clientId,
      timestamp: row.timestamp,
      units: row.units,
      type: row.type,
      ...(row.note != null ? { note: row.note } : {}),
      ...(row.foodLogId != null ? { foodLogId: row.foodLogId } : {}),
      ...(row.insulinType != null ? { insulinType: row.insulinType } : {}),
      ...(row.recommendedUnits != null ? { recommendedUnits: row.recommendedUnits } : {}),
      ...(row.manualOverride != null ? { manualOverride: row.manualOverride } : {}),
    });
  }

  const sticks = await ctx.db
    .query("careFingerSticks")
    .withIndex("by_patient_time", (q) => q.eq("patientUserId", fromPatientUserId))
    .order("desc")
    .take(FINGER_STICK_CAP);
  for (const row of sticks) {
    const existing = await ctx.db
      .query("careFingerSticks")
      .withIndex("by_patient_client", (q) =>
        q.eq("patientUserId", toPatientUserId).eq("clientId", row.clientId),
      )
      .first();
    if (existing) continue;
    const auth = bylineFor(row);
    await ctx.db.insert("careFingerSticks", {
      patientUserId: toPatientUserId,
      ...(auth.authorUserId ? { authorUserId: auth.authorUserId } : {}),
      authorName: auth.authorName,
      createdAt: row.createdAt,
      clientId: row.clientId,
      timestamp: row.timestamp,
      glucose: row.glucose,
      ...(row.cgmGlucose != null ? { cgmGlucose: row.cgmGlucose } : {}),
      ...(row.cgmTimestamp != null ? { cgmTimestamp: row.cgmTimestamp } : {}),
      ...(row.cgmTrend != null ? { cgmTrend: row.cgmTrend } : {}),
      ...(row.reason != null ? { reason: row.reason } : {}),
      ...(row.note != null ? { note: row.note } : {}),
    });
  }

  const medicine = await ctx.db
    .query("careMedicineLogs")
    .withIndex("by_patient_time", (q) => q.eq("patientUserId", fromPatientUserId))
    .order("desc")
    .take(MEDICINE_CAP);
  for (const row of medicine) {
    const existing = await ctx.db
      .query("careMedicineLogs")
      .withIndex("by_patient_client", (q) => q.eq("patientUserId", toPatientUserId).eq("clientId", row.clientId))
      .first();
    if (existing) continue;
    const auth = bylineFor(row);
    await ctx.db.insert("careMedicineLogs", {
      patientUserId: toPatientUserId,
      ...(auth.authorUserId ? { authorUserId: auth.authorUserId } : {}),
      authorName: auth.authorName,
      createdAt: row.createdAt,
      clientId: row.clientId,
      timestamp: row.timestamp,
      name: row.name,
      ...(row.detail != null ? { detail: row.detail } : {}),
      ...(row.amount != null ? { amount: row.amount } : {}),
      ...(row.reason != null ? { reason: row.reason } : {}),
      ...(row.source != null ? { source: row.source } : {}),
      ...(row.ndc != null ? { ndc: row.ndc } : {}),
    });
  }

  const pens = await ctx.db
    .query("carePens")
    .withIndex("by_patient_opened", (q) => q.eq("patientUserId", fromPatientUserId))
    .order("desc")
    .take(PEN_CAP);
  for (const row of pens) {
    const existing = await ctx.db
      .query("carePens")
      .withIndex("by_patient_client", (q) => q.eq("patientUserId", toPatientUserId).eq("clientId", row.clientId))
      .first();
    if (existing) continue;
    const auth = bylineFor(row);
    await ctx.db.insert("carePens", {
      patientUserId: toPatientUserId,
      ...(auth.authorUserId ? { authorUserId: auth.authorUserId } : {}),
      authorName: auth.authorName,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      clientId: row.clientId,
      insulinLabel: row.insulinLabel,
      ...(row.form != null ? { form: row.form } : {}),
      ...(row.name != null ? { name: row.name } : {}),
      openedOn: row.openedOn,
      goodForDays: row.goodForDays,
      ...(row.endedOn != null ? { endedOn: row.endedOn } : {}),
      ...(row.endReason != null ? { endReason: row.endReason } : {}),
    });
  }

  await pruneFood(ctx, toPatientUserId);
  await pruneInsulin(ctx, toPatientUserId);
  await pruneFingerSticks(ctx, toPatientUserId);
  await pruneMedicine(ctx, toPatientUserId);
  await prunePens(ctx, toPatientUserId);
}

// ─── account-authorized mutations (patient + co-guardians) ───────────────────────────────────

export const addFoodLog = mutation({
  args: {
    ...legacyAuthArgs,
    patientUserId: v.id("users"),
    entry: foodEntryPayload,
  },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    // "Log to myself" lands in the caller's circle bucket, so a co-guardian's entry reaches everyone.
    const patientUserId =
      args.patientUserId === user._id ? await circleBucketFor(ctx, user._id) : args.patientUserId;
    const auth = await resolveAccountWriteAuth(ctx, user._id, patientUserId);
    if (!auth) throw new ConvexError("Not allowed to log for this patient");
    await upsertFood(ctx, patientUserId, auth, args.entry);
  },
});

export const addInsulinLog = mutation({
  args: {
    ...legacyAuthArgs,
    patientUserId: v.id("users"),
    entry: insulinEntryPayload,
  },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId =
      args.patientUserId === user._id ? await circleBucketFor(ctx, user._id) : args.patientUserId;
    const auth = await resolveAccountWriteAuth(ctx, user._id, patientUserId);
    if (!auth) throw new ConvexError("Not allowed to log for this patient");
    await upsertInsulin(ctx, patientUserId, auth, args.entry);
  },
});

/** Idempotent bulk import — used once to migrate a device's local AsyncStorage logs to the cloud. */
export const addFingerStick = mutation({
  args: {
    ...legacyAuthArgs,
    patientUserId: v.id("users"),
    entry: fingerStickEntryPayload,
  },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId =
      args.patientUserId === user._id ? await circleBucketFor(ctx, user._id) : args.patientUserId;
    const auth = await resolveAccountWriteAuth(ctx, user._id, patientUserId);
    if (!auth) throw new ConvexError("Not allowed to log for this patient");
    await upsertFingerStick(ctx, patientUserId, auth, args.entry);
  },
});

export const addMedicineLog = mutation({
  args: {
    ...legacyAuthArgs,
    patientUserId: v.id("users"),
    entry: medicineEntryPayload,
  },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId =
      args.patientUserId === user._id ? await circleBucketFor(ctx, user._id) : args.patientUserId;
    const auth = await resolveAccountWriteAuth(ctx, user._id, patientUserId);
    if (!auth) throw new ConvexError("Not allowed to log for this patient");
    await upsertMedicine(ctx, patientUserId, auth, args.entry);
  },
});

export const savePen = mutation({
  args: {
    ...legacyAuthArgs,
    patientUserId: v.id("users"),
    pen: penPayload,
  },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId =
      args.patientUserId === user._id ? await circleBucketFor(ctx, user._id) : args.patientUserId;
    const auth = await resolveAccountWriteAuth(ctx, user._id, patientUserId);
    if (!auth) throw new ConvexError("Not allowed to log for this patient");
    await savePenRow(ctx, patientUserId, auth, args.pen);
  },
});

export const importLogs = mutation({
  args: {
    ...legacyAuthArgs,
    patientUserId: v.id("users"),
    food: v.array(foodEntryPayload),
    insulin: v.array(insulinEntryPayload),
  },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId =
      args.patientUserId === user._id ? await circleBucketFor(ctx, user._id) : args.patientUserId;
    const auth = await resolveAccountWriteAuth(ctx, user._id, patientUserId);
    if (!auth) throw new ConvexError("Not allowed to log for this patient");
    for (const entry of args.food) await upsertFood(ctx, patientUserId, auth, entry);
    for (const entry of args.insulin) await upsertInsulin(ctx, patientUserId, auth, entry);
  },
});

// ─── external-code-authorized mutations ──────────────────────────────────────────────────────

/** A child logs under the patient's own name; a caregiver logs under the code's label. */
async function codeAuthorName(
  ctx: MutationCtx,
  row: { kind?: "caregiver" | "child"; label: string; patientUserId: Id<"users"> },
): Promise<string> {
  return row.kind === "child" ? await patientDisplayName(ctx, row.patientUserId) : row.label;
}

/**
 * The byline for a log written via an access code. A signed-in Caregiver (school-nurse) account
 * logging through a code it holds is credited to THAT account (name + authorUserId, which drives the
 * live re-derivation on read) — so guardians see the nurse's real name. An accountless access-code
 * session (kid device / teacher with just a code) falls back to the child's name / the code label.
 */
async function viaCodeWriteAuth(
  ctx: MutationCtx,
  row: { kind?: "caregiver" | "child"; label: string; code: string; patientUserId: Id<"users"> },
  authorUserId: Id<"users"> | undefined,
  passwordHash: string | undefined,
): Promise<WriteAuth> {
  // Credit the VERIFIED caller — never the id the client asked us to credit. `userCompat` resolves
  // the Clerk identity and IGNORES its `userId` argument, so the old `authorUserId && userCompat(…)`
  // guard was truthy for any signed-in caller and then wrote whatever `authorUserId` the client
  // sent. That mis-attributes a log to another account (a device whose cached `convexUserId` has
  // drifted from its Clerk row credits the wrong person), and the byline on read keys off this
  // field. Presence of `authorUserId` still signals "a signed-in account is logging through this
  // code"; its VALUE is no longer trusted.
  if (authorUserId) {
    const caller = await userCompat(ctx, { userId: authorUserId, passwordHash });
    if (caller) {
      /**
       * A signed-in caregiver (nurse) account writing through a CAREGIVER code is shown under that
       * code's LABEL — the guardian issued the code and named it, so "Marcy Hoffman" is what they
       * recognise, not whatever the nurse happens to have typed into her own profile.
       *
       * A CHILD code is the exception: its label/patient name is the KID, so crediting a nurse's
       * entry that way would attribute her log to the child. There we fall back to the account's own
       * name. `authorUserId` is kept in both cases, so the nurse's own device still reads "by you"
       * (and it identifies her exactly — better than the code, which anyone holding it would match).
       */
      const authorName =
        row.kind === "child"
          ? await guardianDisplayName(ctx, caller._id)
          : row.label.trim() || (await guardianDisplayName(ctx, caller._id));
      return { authorUserId: caller._id, authorName };
    }
  }
  // Accountless code session: stamp WHICH code wrote this. The label alone can't identify the writer
  // (two codes can share a label, and a label like "me" is meaningless to anyone else).
  return { authorCode: row.code, authorName: await codeAuthorName(ctx, row) };
}

export const addFoodLogViaCode = mutation({
  args: {
    code: v.string(),
    entry: foodEntryPayload,
    // Set when a signed-in caregiver account logs through the code (attributes the log to them).
    authorUserId: v.optional(v.id("users")),
    passwordHash: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await resolveActiveAccessCode(ctx, args.code);
    if (!row || !row.permissions.log) throw new ConvexError("This code cannot add logs");
    if (!careAccessAllowed(row.access as CareAccess, Date.now())) throw new ConvexError("Outside this code's schedule");
    const auth = await viaCodeWriteAuth(ctx, row, args.authorUserId, args.passwordHash);
    await upsertFood(ctx, row.patientUserId, auth, args.entry, row.code);
  },
});

export const addInsulinLogViaCode = mutation({
  args: {
    code: v.string(),
    entry: insulinEntryPayload,
    authorUserId: v.optional(v.id("users")),
    passwordHash: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await resolveActiveAccessCode(ctx, args.code);
    if (!row || !row.permissions.log) throw new ConvexError("This code cannot add logs");
    if (!careAccessAllowed(row.access as CareAccess, Date.now())) throw new ConvexError("Outside this code's schedule");
    const auth = await viaCodeWriteAuth(ctx, row, args.authorUserId, args.passwordHash);
    await upsertInsulin(ctx, row.patientUserId, auth, args.entry, row.code);
  },
});

export const addFingerStickViaCode = mutation({
  args: {
    code: v.string(),
    entry: fingerStickEntryPayload,
    authorUserId: v.optional(v.id("users")),
    passwordHash: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await resolveActiveAccessCode(ctx, args.code);
    if (!row || !row.permissions.log) throw new ConvexError("This code cannot add logs");
    if (!careAccessAllowed(row.access as CareAccess, Date.now())) throw new ConvexError("Outside this code's schedule");
    const auth = await viaCodeWriteAuth(ctx, row, args.authorUserId, args.passwordHash);
    await upsertFingerStick(ctx, row.patientUserId, auth, args.entry);
  },
});

export const addMedicineLogViaCode = mutation({
  args: {
    code: v.string(),
    entry: medicineEntryPayload,
    authorUserId: v.optional(v.id("users")),
    passwordHash: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await resolveActiveAccessCode(ctx, args.code);
    if (!row || !row.permissions.log) throw new ConvexError("This code cannot add logs");
    if (!careAccessAllowed(row.access as CareAccess, Date.now())) throw new ConvexError("Outside this code's schedule");
    const auth = await viaCodeWriteAuth(ctx, row, args.authorUserId, args.passwordHash);
    await upsertMedicine(ctx, row.patientUserId, auth, args.entry);
  },
});

export const savePenViaCode = mutation({
  args: {
    code: v.string(),
    pen: penPayload,
    authorUserId: v.optional(v.id("users")),
    passwordHash: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await resolveActiveAccessCode(ctx, args.code);
    if (!row || !row.permissions.log) throw new ConvexError("This code cannot add logs");
    if (!careAccessAllowed(row.access as CareAccess, Date.now())) throw new ConvexError("Outside this code's schedule");
    const auth = await viaCodeWriteAuth(ctx, row, args.authorUserId, args.passwordHash);
    await savePenRow(ctx, row.patientUserId, auth, args.pen);
  },
});

// ─── reads ───────────────────────────────────────────────────────────────────────────────────

/**
 * Prefer the author's CURRENT name (re-derived on read) over the row's stored snapshot — for accounts
 * AND for access codes.
 *
 * The code case matters because a code's label is now editable: renaming "me" to "Marcy" has to fix
 * every byline she has already written, not just future ones. Falls back to the stored snapshot when
 * the code has since been retired, so history doesn't lose its author.
 */
function bylineFor(
  row: { authorUserId?: string; authorCode?: string; authorName: string },
  liveNames: Map<string, string>,
  liveCodeNames?: Map<string, string>,
): string {
  if (row.authorUserId) {
    const live = liveNames.get(row.authorUserId);
    if (live) return live;
  }
  if (row.authorCode && liveCodeNames) {
    const live = liveCodeNames.get(row.authorCode);
    if (live) return live;
  }
  return row.authorName;
}

function mapFood(
  row: {
    clientId: string; timestamp: string; foodName: string; estimatedCarbs: number;
    insulinUnits: number; confidence: "high" | "medium" | "low"; fromPhoto: boolean;
    photoUri?: string; fatGrams?: number; proteinGrams?: number;
    absorption?: "fast" | "medium" | "slow";
    authorUserId?: string; authorCode?: string; authorName: string; edited?: boolean;
  },
  liveNames: Map<string, string>,
  liveCodeNames?: Map<string, string>,
) {
  return {
    id: row.clientId,
    timestamp: row.timestamp,
    foodName: row.foodName,
    estimatedCarbs: row.estimatedCarbs,
    insulinUnits: row.insulinUnits,
    confidence: row.confidence,
    fromPhoto: row.fromPhoto,
    photoUri: row.photoUri,
    fatGrams: row.fatGrams,
    proteinGrams: row.proteinGrams,
    absorption: row.absorption,
    authorUserId: row.authorUserId,
    authorName: bylineFor(row, liveNames, liveCodeNames),
    authorCode: row.authorCode,
    edited: row.edited,
  };
}

function mapInsulin(
  row: {
    clientId: string; timestamp: string; units: number;
    type: "bolus" | "correction" | "manual" | "basal"; note?: string; foodLogId?: string;
    insulinType?: string; recommendedUnits?: number; manualOverride?: boolean;
    authorUserId?: string; authorCode?: string; authorName: string; edited?: boolean;
  },
  liveNames: Map<string, string>,
  liveCodeNames?: Map<string, string>,
) {
  return {
    id: row.clientId,
    timestamp: row.timestamp,
    units: row.units,
    type: row.type,
    note: row.note,
    foodLogId: row.foodLogId,
    insulinType: row.insulinType,
    recommendedUnits: row.recommendedUnits,
    manualOverride: row.manualOverride,
    authorUserId: row.authorUserId,
    authorName: bylineFor(row, liveNames, liveCodeNames),
    authorCode: row.authorCode,
    edited: row.edited,
  };
}

function mapFingerStick(
  row: {
    clientId: string; timestamp: string; glucose: number; cgmGlucose?: number; cgmTimestamp?: string;
    cgmTrend?: string; reason?: typeof fingerStickReason.type; note?: string;
    authorUserId?: string; authorCode?: string; authorName: string;
  },
  liveNames: Map<string, string>,
  liveCodeNames?: Map<string, string>,
) {
  return {
    id: row.clientId,
    timestamp: row.timestamp,
    glucose: row.glucose,
    cgmGlucose: row.cgmGlucose,
    cgmTimestamp: row.cgmTimestamp,
    cgmTrend: row.cgmTrend,
    reason: row.reason,
    note: row.note,
    authorUserId: row.authorUserId,
    authorName: bylineFor(row, liveNames, liveCodeNames),
    authorCode: row.authorCode,
  };
}

function mapPen(
  row: {
    clientId: string; insulinLabel: string; form?: "pen" | "vial"; name?: string; openedOn: string; goodForDays: number;
    endedOn?: string; endReason?: typeof penEndReason.type; createdAt: number;
    authorUserId?: string; authorCode?: string; authorName: string;
  },
  liveNames: Map<string, string>,
  liveCodeNames?: Map<string, string>,
) {
  return {
    id: row.clientId,
    // `timestamp` = when the pen was started; lets the shared merge helpers order pens like logs.
    timestamp: new Date(row.createdAt).toISOString(),
    insulinLabel: row.insulinLabel,
    form: row.form,
    name: row.name,
    openedOn: row.openedOn,
    goodForDays: row.goodForDays,
    endedOn: row.endedOn,
    endReason: row.endReason,
    authorUserId: row.authorUserId,
    authorName: bylineFor(row, liveNames, liveCodeNames),
    authorCode: row.authorCode,
  };
}

async function readLogs(ctx: QueryCtx, patientUserId: Id<"users">) {
  const [food, insulin, sticks, pens] = await Promise.all([
    ctx.db
      .query("careFoodLogs")
      .withIndex("by_patient_time", (q) => q.eq("patientUserId", patientUserId))
      .order("desc")
      .take(FOOD_CAP),
    ctx.db
      .query("careInsulinLogs")
      .withIndex("by_patient_time", (q) => q.eq("patientUserId", patientUserId))
      .order("desc")
      .take(INSULIN_CAP),
    ctx.db
      .query("careFingerSticks")
      .withIndex("by_patient_time", (q) => q.eq("patientUserId", patientUserId))
      .order("desc")
      .take(FINGER_STICK_CAP),
    ctx.db
      .query("carePens")
      .withIndex("by_patient_opened", (q) => q.eq("patientUserId", patientUserId))
      .order("desc")
      .take(PEN_CAP),
  ]);
  // Re-derive each account-author's CURRENT guardian name once (a circle has ≤4 guardians, so this
  // is a handful of lookups regardless of log count). This makes bylines always show the guardian's
  // live name — repairing rows stored under the child's name and reflecting later name changes.
  // Access-code logs (child/caregiver, no authorUserId) keep their stored label.
  const authorIds = new Set<string>();
  for (const r of food) if (r.authorUserId) authorIds.add(r.authorUserId);
  for (const r of insulin) if (r.authorUserId) authorIds.add(r.authorUserId);
  for (const r of sticks) if (r.authorUserId) authorIds.add(r.authorUserId);
  for (const r of pens) if (r.authorUserId) authorIds.add(r.authorUserId);
  const liveNames = new Map<string, string>();
  for (const id of authorIds) {
    liveNames.set(id, await guardianDisplayName(ctx, id as Id<"users">));
  }
  // Same treatment for code-written rows: resolve each code's CURRENT label so a rename reaches the
  // bylines it has already written. Child codes stay credited to the patient, matching the write path.
  const authorCodes = new Set<string>();
  for (const r of food) if (r.authorCode) authorCodes.add(r.authorCode);
  for (const r of insulin) if (r.authorCode) authorCodes.add(r.authorCode);
  for (const r of sticks) if (r.authorCode) authorCodes.add(r.authorCode);
  for (const r of pens) if (r.authorCode) authorCodes.add(r.authorCode);
  const liveCodeNames = new Map<string, string>();
  for (const code of authorCodes) {
    const row = await ctx.db
      .query("careAccessCodes")
      .withIndex("by_code", (q) => q.eq("code", code))
      .first();
    if (!row) continue; // retired code — keep the stored snapshot so history keeps an author
    liveCodeNames.set(
      code,
      (row.kind ?? "caregiver") === "child"
        ? await patientDisplayName(ctx, row.patientUserId)
        : row.label,
    );
  }
  return {
    foodLog: food.map((r) => mapFood(r, liveNames, liveCodeNames)),
    insulinLog: insulin.map((r) => mapInsulin(r, liveNames, liveCodeNames)),
    fingerStickLog: sticks.map((r) => mapFingerStick(r, liveNames, liveCodeNames)),
    penLog: pens.map((r) => mapPen(r, liveNames, liveCodeNames)),
  };
}

/** Merged authored logs for a patient — patient themselves or an authorized co-guardian. */
export const listLogs = query({
  args: { ...legacyAuthArgs, patientUserId: v.id("users") },
  handler: async (ctx, args) => {
    const user = await userCompat(ctx, args);
    if (!user) return null;
    // A member asking for "my logs" is served the circle's pool. If their grant/schedule currently
    // blocks viewing it, they get EMPTY logs — never their stale pre-link private bucket, which
    // would silently mislead the dose calculator.
    const patientUserId =
      args.patientUserId === user._id ? await circleBucketFor(ctx, user._id) : args.patientUserId;
    if (!(await resolveAccountReadAuth(ctx, user._id, patientUserId))) {
      if (patientUserId !== args.patientUserId) return { foodLog: [], insulinLog: [], fingerStickLog: [], penLog: [] };
      return null;
    }
    return await readLogs(ctx, patientUserId);
  },
});

// ─── clear-all (patient or active co-guardian) ───────────────────────────────────────────────

/**
 * Caller may clear a patient's logs when they are the patient, or an active co-guardian whose
 * grant includes writing logs — the same `permissions.log` gate every other member write uses.
 * Clearing is the most destructive log write there is, so a view-only member never qualifies.
 */
async function resolveClearAuth(
  ctx: MutationCtx,
  callerUserId: Id<"users">,
  patientUserId: Id<"users">,
): Promise<boolean> {
  if (callerUserId === patientUserId) return true;
  const link = await ctx.db
    .query("careLinks")
    .withIndex("by_patient_member", (q) =>
      q.eq("patientUserId", patientUserId).eq("memberUserId", callerUserId),
    )
    .first();
  return !!link && link.status === "active" && link.permissions.log;
}

/** One bounded chunk of a food wipe; says whether more rows remain. */
async function clearFoodChunkFor(ctx: MutationCtx, patientUserId: Id<"users">): Promise<boolean> {
  const rows = await ctx.db
    .query("careFoodLogs")
    .withIndex("by_patient_time", (q) => q.eq("patientUserId", patientUserId))
    .take(CLEAR_CHUNK + 1);
  for (const row of rows.slice(0, CLEAR_CHUNK)) await deleteFoodRow(ctx, row);
  return rows.length > CLEAR_CHUNK;
}

async function clearInsulinChunkFor(ctx: MutationCtx, patientUserId: Id<"users">): Promise<boolean> {
  const rows = await ctx.db
    .query("careInsulinLogs")
    .withIndex("by_patient_time", (q) => q.eq("patientUserId", patientUserId))
    .take(CLEAR_CHUNK + 1);
  for (const row of rows.slice(0, CLEAR_CHUNK)) await ctx.db.delete(row._id);
  return rows.length > CLEAR_CHUNK;
}

export const clearFood = mutation({
  args: { ...legacyAuthArgs, patientUserId: v.id("users") },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId =
      args.patientUserId === user._id ? await circleBucketFor(ctx, user._id) : args.patientUserId;
    if (!(await resolveClearAuth(ctx, user._id, patientUserId))) throw new ConvexError("Not allowed");
    if (await clearFoodChunkFor(ctx, patientUserId)) {
      await ctx.scheduler.runAfter(0, internal.careLogs.clearFoodChunk, {
        patientUserId,
        remainingChunks: 50,
      });
    }
  },
});

/** Continuation of `clearFood`: authorization happened in the scheduling mutation. */
export const clearFoodChunk = internalMutation({
  args: { patientUserId: v.id("users"), remainingChunks: v.number() },
  handler: async (ctx, args) => {
    if (args.remainingChunks <= 0) return;
    if (await clearFoodChunkFor(ctx, args.patientUserId)) {
      await ctx.scheduler.runAfter(0, internal.careLogs.clearFoodChunk, {
        patientUserId: args.patientUserId,
        remainingChunks: args.remainingChunks - 1,
      });
    }
  },
});

export const clearInsulin = mutation({
  args: { ...legacyAuthArgs, patientUserId: v.id("users") },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId =
      args.patientUserId === user._id ? await circleBucketFor(ctx, user._id) : args.patientUserId;
    if (!(await resolveClearAuth(ctx, user._id, patientUserId))) throw new ConvexError("Not allowed");
    if (await clearInsulinChunkFor(ctx, patientUserId)) {
      await ctx.scheduler.runAfter(0, internal.careLogs.clearInsulinChunk, {
        patientUserId,
        remainingChunks: 50,
      });
    }
  },
});

/** Continuation of `clearInsulin`: authorization happened in the scheduling mutation. */
export const clearInsulinChunk = internalMutation({
  args: { patientUserId: v.id("users"), remainingChunks: v.number() },
  handler: async (ctx, args) => {
    if (args.remainingChunks <= 0) return;
    if (await clearInsulinChunkFor(ctx, args.patientUserId)) {
      await ctx.scheduler.runAfter(0, internal.careLogs.clearInsulinChunk, {
        patientUserId: args.patientUserId,
        remainingChunks: args.remainingChunks - 1,
      });
    }
  },
});

/** Merged authored logs for an external access-code viewer (view-logs grant + open schedule). */
export const listLogsViaCode = query({
  args: { code: v.string() },
  handler: async (ctx, args) => {
    const row = await resolveActiveAccessCode(ctx, args.code);
    if (!row || !row.permissions.viewLogs) return null;
    if (!careAccessAllowed(row.access as CareAccess, Date.now())) return null;
    return await readLogs(ctx, row.patientUserId);
  },
});

// ─── medicine (its own list, so the dose calculator's log pool never sees it) ────────────────

async function readMedicine(ctx: QueryCtx, patientUserId: Id<"users">) {
  const rows = await ctx.db
    .query("careMedicineLogs")
    .withIndex("by_patient_time", (q) => q.eq("patientUserId", patientUserId))
    .order("desc")
    .take(MEDICINE_CAP);
  // Same live-byline rule as readLogs: current guardian names, current code labels.
  const liveNames = new Map<string, string>();
  const liveCodeNames = new Map<string, string>();
  for (const r of rows) {
    if (r.authorUserId && !liveNames.has(r.authorUserId)) {
      liveNames.set(r.authorUserId, await guardianDisplayName(ctx, r.authorUserId));
    }
    if (r.authorCode && !liveCodeNames.has(r.authorCode)) {
      const code = await ctx.db
        .query("careAccessCodes")
        .withIndex("by_code", (q) => q.eq("code", r.authorCode!))
        .first();
      if (code) {
        liveCodeNames.set(
          r.authorCode,
          (code.kind ?? "caregiver") === "child" ? await patientDisplayName(ctx, code.patientUserId) : code.label,
        );
      }
    }
  }
  return rows.map((r) => ({
    id: r.clientId,
    timestamp: r.timestamp,
    name: r.name,
    detail: r.detail,
    amount: r.amount,
    reason: r.reason,
    source: r.source,
    ndc: r.ndc,
    authorUserId: r.authorUserId,
    authorName: bylineFor(r, liveNames, liveCodeNames),
    authorCode: r.authorCode,
  }));
}

/** Medicine given, newest first, for the patient or an authorized co-guardian. */
export const listMedicine = query({
  args: { ...legacyAuthArgs, patientUserId: v.id("users") },
  handler: async (ctx, args) => {
    const user = await userCompat(ctx, args);
    if (!user) return null;
    const patientUserId =
      args.patientUserId === user._id ? await circleBucketFor(ctx, user._id) : args.patientUserId;
    if (!(await resolveAccountReadAuth(ctx, user._id, patientUserId))) return [];
    return await readMedicine(ctx, patientUserId);
  },
});

export const listMedicineViaCode = query({
  args: { code: v.string() },
  handler: async (ctx, args) => {
    const row = await resolveActiveAccessCode(ctx, args.code);
    if (!row || !row.permissions.viewLogs) return null;
    if (!careAccessAllowed(row.access as CareAccess, Date.now())) return null;
    return await readMedicine(ctx, row.patientUserId);
  },
});

// ─── per-entry delete + edit (patient / co-guardian, or via an access code with the log grant) ──
// Editing/deleting a single shared row propagates to everyone in the circle and to every access-code
// viewer, and (since the calculator reads the same pool) removes/updates it from all future dose math.
// An edit stamps `edited: true` so viewers can see the entry was changed.

const foodEditPatch = v.object({
  foodName: v.optional(v.string()),
  estimatedCarbs: v.optional(v.number()),
  insulinUnits: v.optional(v.number()),
  timestamp: v.optional(v.string()),
});

const insulinEditPatch = v.object({
  units: v.optional(v.number()),
  note: v.optional(v.string()),
  timestamp: v.optional(v.string()),
});

async function findFoodRow(ctx: MutationCtx, patientUserId: Id<"users">, clientId: string) {
  return await ctx.db
    .query("careFoodLogs")
    .withIndex("by_patient_client", (q) => q.eq("patientUserId", patientUserId).eq("clientId", clientId))
    .first();
}

async function findInsulinRow(ctx: MutationCtx, patientUserId: Id<"users">, clientId: string) {
  return await ctx.db
    .query("careInsulinLogs")
    .withIndex("by_patient_client", (q) => q.eq("patientUserId", patientUserId).eq("clientId", clientId))
    .first();
}

async function patchFoodRow(ctx: MutationCtx, row: NonNullable<Awaited<ReturnType<typeof findFoodRow>>>, patch: typeof foodEditPatch.type) {
  await ctx.db.patch(row._id, {
    ...(patch.foodName !== undefined ? { foodName: patch.foodName } : {}),
    ...(patch.estimatedCarbs !== undefined ? { estimatedCarbs: patch.estimatedCarbs } : {}),
    ...(patch.insulinUnits !== undefined ? { insulinUnits: patch.insulinUnits } : {}),
    ...(patch.timestamp !== undefined ? { timestamp: patch.timestamp } : {}),
    edited: true,
  });
}

async function patchInsulinRow(ctx: MutationCtx, row: NonNullable<Awaited<ReturnType<typeof findInsulinRow>>>, patch: typeof insulinEditPatch.type) {
  await ctx.db.patch(row._id, {
    ...(patch.units !== undefined ? { units: patch.units } : {}),
    ...(patch.note !== undefined ? { note: patch.note } : {}),
    ...(patch.timestamp !== undefined ? { timestamp: patch.timestamp } : {}),
    edited: true,
  });
}

/** Resolve the circle bucket + write auth for an account-authorized per-entry edit/delete. */
async function accountEntryAuth(ctx: MutationCtx, userId: Id<"users">, patientUserIdArg: Id<"users">): Promise<Id<"users">> {
  const patientUserId = patientUserIdArg === userId ? await circleBucketFor(ctx, userId) : patientUserIdArg;
  if (!(await resolveAccountWriteAuth(ctx, userId, patientUserId))) throw new ConvexError("Not allowed to edit this log");
  return patientUserId;
}

/** Resolve the patient bucket for an access-code per-entry edit/delete (requires the log grant). */
async function codeEntryAuth(ctx: MutationCtx, code: string): Promise<Id<"users">> {
  const row = await resolveActiveAccessCode(ctx, code);
  if (!row || !row.permissions.log) throw new ConvexError("This code cannot edit logs");
  if (!careAccessAllowed(row.access as CareAccess, Date.now())) throw new ConvexError("Outside this code's schedule");
  return row.patientUserId;
}

export const deleteFoodLog = mutation({
  args: { ...legacyAuthArgs, patientUserId: v.id("users"), clientId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId = await accountEntryAuth(ctx, user._id, args.patientUserId);
    const row = await findFoodRow(ctx, patientUserId, args.clientId);
    if (row) await deleteFoodRow(ctx, row);
  },
});

export const deleteInsulinLog = mutation({
  args: { ...legacyAuthArgs, patientUserId: v.id("users"), clientId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId = await accountEntryAuth(ctx, user._id, args.patientUserId);
    const row = await findInsulinRow(ctx, patientUserId, args.clientId);
    if (row) await ctx.db.delete(row._id);
  },
});

async function findFingerStickRow(ctx: MutationCtx, patientUserId: Id<"users">, clientId: string) {
  return await ctx.db
    .query("careFingerSticks")
    .withIndex("by_patient_client", (q) => q.eq("patientUserId", patientUserId).eq("clientId", clientId))
    .first();
}

export const deleteFingerStick = mutation({
  args: { ...legacyAuthArgs, patientUserId: v.id("users"), clientId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId = await accountEntryAuth(ctx, user._id, args.patientUserId);
    const row = await findFingerStickRow(ctx, patientUserId, args.clientId);
    if (row) await ctx.db.delete(row._id);
  },
});

export const deleteFingerStickViaCode = mutation({
  args: { code: v.string(), clientId: v.string() },
  handler: async (ctx, args) => {
    const patientUserId = await codeEntryAuth(ctx, args.code);
    const row = await findFingerStickRow(ctx, patientUserId, args.clientId);
    if (row) await ctx.db.delete(row._id);
  },
});

async function findMedicineRow(ctx: MutationCtx, patientUserId: Id<"users">, clientId: string) {
  return await ctx.db
    .query("careMedicineLogs")
    .withIndex("by_patient_client", (q) => q.eq("patientUserId", patientUserId).eq("clientId", clientId))
    .first();
}

export const deleteMedicineLog = mutation({
  args: { ...legacyAuthArgs, patientUserId: v.id("users"), clientId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId = await accountEntryAuth(ctx, user._id, args.patientUserId);
    const row = await findMedicineRow(ctx, patientUserId, args.clientId);
    if (row) await ctx.db.delete(row._id);
  },
});

export const deleteMedicineLogViaCode = mutation({
  args: { code: v.string(), clientId: v.string() },
  handler: async (ctx, args) => {
    const patientUserId = await codeEntryAuth(ctx, args.code);
    const row = await findMedicineRow(ctx, patientUserId, args.clientId);
    if (row) await ctx.db.delete(row._id);
  },
});

async function findPenRow(ctx: MutationCtx, patientUserId: Id<"users">, clientId: string) {
  return await ctx.db
    .query("carePens")
    .withIndex("by_patient_client", (q) => q.eq("patientUserId", patientUserId).eq("clientId", clientId))
    .first();
}

/** "Delete, added by mistake" — the row goes away entirely (an ENDED pen stays for History). */
export const deletePen = mutation({
  args: { ...legacyAuthArgs, patientUserId: v.id("users"), clientId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId = await accountEntryAuth(ctx, user._id, args.patientUserId);
    const row = await findPenRow(ctx, patientUserId, args.clientId);
    if (row) await ctx.db.delete(row._id);
  },
});

export const deletePenViaCode = mutation({
  args: { code: v.string(), clientId: v.string() },
  handler: async (ctx, args) => {
    const patientUserId = await codeEntryAuth(ctx, args.code);
    const row = await findPenRow(ctx, patientUserId, args.clientId);
    if (row) await ctx.db.delete(row._id);
  },
});

export const updateFoodLog = mutation({
  args: { ...legacyAuthArgs, patientUserId: v.id("users"), clientId: v.string(), patch: foodEditPatch },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId = await accountEntryAuth(ctx, user._id, args.patientUserId);
    const row = await findFoodRow(ctx, patientUserId, args.clientId);
    if (row) await patchFoodRow(ctx, row, args.patch);
  },
});

export const updateInsulinLog = mutation({
  args: { ...legacyAuthArgs, patientUserId: v.id("users"), clientId: v.string(), patch: insulinEditPatch },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId = await accountEntryAuth(ctx, user._id, args.patientUserId);
    const row = await findInsulinRow(ctx, patientUserId, args.clientId);
    if (row) await patchInsulinRow(ctx, row, args.patch);
  },
});

export const deleteFoodLogViaCode = mutation({
  args: { code: v.string(), clientId: v.string() },
  handler: async (ctx, args) => {
    const patientUserId = await codeEntryAuth(ctx, args.code);
    const row = await findFoodRow(ctx, patientUserId, args.clientId);
    if (row) await deleteFoodRow(ctx, row);
  },
});

export const deleteInsulinLogViaCode = mutation({
  args: { code: v.string(), clientId: v.string() },
  handler: async (ctx, args) => {
    const patientUserId = await codeEntryAuth(ctx, args.code);
    const row = await findInsulinRow(ctx, patientUserId, args.clientId);
    if (row) await ctx.db.delete(row._id);
  },
});

export const updateFoodLogViaCode = mutation({
  args: { code: v.string(), clientId: v.string(), patch: foodEditPatch },
  handler: async (ctx, args) => {
    const patientUserId = await codeEntryAuth(ctx, args.code);
    const row = await findFoodRow(ctx, patientUserId, args.clientId);
    if (row) await patchFoodRow(ctx, row, args.patch);
  },
});

export const updateInsulinLogViaCode = mutation({
  args: { code: v.string(), clientId: v.string(), patch: insulinEditPatch },
  handler: async (ctx, args) => {
    const patientUserId = await codeEntryAuth(ctx, args.code);
    const row = await findInsulinRow(ctx, patientUserId, args.clientId);
    if (row) await patchInsulinRow(ctx, row, args.patch);
  },
});

// ─── meal photos (Convex file storage) ───────────────────────────────────────────────────────
// Flow: log the meal as usual → generate an upload URL → POST the image to it (the response is
// { storageId }) → attach it to the entry by clientId. Authorization is the same as editing that
// entry. A photo is deleted with its entry (delete, clear, the FOOD_CAP prune) or when replaced.
// Storage ids never leave the backend in reads; the doctor portal gets photos via the api-server.

/** Under the api-server's 4.5 MB response cap, which streams these to the portal. */
const MAX_FOOD_PHOTO_BYTES = 4 * 1024 * 1024;
/**
 * Formats every browser displays (the doctor portal shows these). No SVG — it can carry script — and
 * no HEIC, which Chrome can't show; the app sends a compressed JPEG. Convex records the type from
 * the upload's Content-Type header.
 */
const FOOD_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

async function attachPhoto(
  ctx: MutationCtx,
  patientUserId: Id<"users">,
  clientId: string,
  storageId: Id<"_storage">,
) {
  const row = await findFoodRow(ctx, patientUserId, clientId);
  if (!row) throw new ConvexError("Log the meal before attaching its photo");
  if (row.photoStorageId === storageId) return; // retry — already attached
  const file = await ctx.db.system.get(storageId);
  if (!file) throw new ConvexError("That upload wasn't found. Upload the photo again");
  // A refused file is left alone rather than deleted: an id in the request isn't proof the caller
  // uploaded it. (A well-behaved app never gets here — it sends a compressed JPEG.)
  const type = file.contentType?.split(";")[0]?.trim().toLowerCase();
  if (!type || !FOOD_PHOTO_TYPES.includes(type) || file.size > MAX_FOOD_PHOTO_BYTES) {
    throw new ConvexError("Meal photos must be JPEG, PNG or WebP images under 4 MB");
  }
  // One upload, one meal — so one entry's photo can't be pointed at from another circle.
  if (await photoInUse(ctx, storageId)) throw new ConvexError("That photo is already attached to another meal");
  const previous = row.photoStorageId;
  await ctx.db.patch(row._id, { photoStorageId: storageId });
  if (previous && !(await photoInUse(ctx, previous))) await ctx.storage.delete(previous);
}

export const generateFoodPhotoUploadUrl = mutation({
  args: { ...legacyAuthArgs, patientUserId: v.id("users") },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    await accountEntryAuth(ctx, user._id, args.patientUserId);
    return await ctx.storage.generateUploadUrl();
  },
});

export const generateFoodPhotoUploadUrlViaCode = mutation({
  args: { code: v.string() },
  handler: async (ctx, args) => {
    await codeEntryAuth(ctx, args.code);
    return await ctx.storage.generateUploadUrl();
  },
});

export const attachFoodPhoto = mutation({
  args: { ...legacyAuthArgs, patientUserId: v.id("users"), clientId: v.string(), storageId: v.id("_storage") },
  handler: async (ctx, args) => {
    const user = await requireUserCompat(ctx, args);
    const patientUserId = await accountEntryAuth(ctx, user._id, args.patientUserId);
    await attachPhoto(ctx, patientUserId, args.clientId, args.storageId);
  },
});

export const attachFoodPhotoViaCode = mutation({
  args: { code: v.string(), clientId: v.string(), storageId: v.id("_storage") },
  handler: async (ctx, args) => {
    const patientUserId = await codeEntryAuth(ctx, args.code);
    await attachPhoto(ctx, patientUserId, args.clientId, args.storageId);
  },
});
