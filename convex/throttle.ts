/**
 * Shared failed-attempt throttle for code-keyed public surfaces (doctor bridge,
 * Visit Summary passes). Same window/lock semantics as doctorAuth/internal.ts,
 * over the generic `rateLimits` table; doctorAuth keeps its own table and policies.
 *
 * Convex mutations are transactional: a THROWN error rolls back every write in the
 * same call, including a just-recorded failure. So `noteFailure` belongs on surfaces
 * that RETURN their failure ({ ok: false } style) rather than throw — which the
 * bridge mutations do. `isLocked` only reads, so it can gate queries too.
 *
 * `subject` is optional everywhere: callers pass the api-forwarded caller key when
 * they have one, and these helpers no-op when they don't (old api deploys in flight).
 */
import type { MutationCtx, QueryCtx } from "./_generated/server";

export const THROTTLE_POLICIES = {
  /** Unknown doctor-bridge codes per caller (hashed client IP forwarded by the api). */
  bridgeCode: { max: 20, windowMs: 60 * 60 * 1000, lockMs: 6 * 60 * 60 * 1000 },
  /** Invalid Visit Summary pass redemptions per caller. */
  trialRedeem: { max: 10, windowMs: 60 * 60 * 1000, lockMs: 6 * 60 * 60 * 1000 },
} as const;

export type ThrottlePolicy = keyof typeof THROTTLE_POLICIES;

async function rowFor(ctx: QueryCtx | MutationCtx, key: string) {
  return await ctx.db
    .query("rateLimits")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();
}

/** True while this caller is locked out of the given surface. */
export async function isLocked(
  ctx: QueryCtx | MutationCtx,
  policy: ThrottlePolicy,
  subject: string | undefined,
): Promise<boolean> {
  if (!subject) return false;
  const row = await rowFor(ctx, `${policy}:${subject}`);
  return row?.lockedUntil != null && row.lockedUntil > Date.now();
}

/** Count one failure; the key locks once the policy's limit is reached inside the window. */
export async function noteFailure(
  ctx: MutationCtx,
  policy: ThrottlePolicy,
  subject: string | undefined,
): Promise<void> {
  if (!subject) return;
  const { max, windowMs, lockMs } = THROTTLE_POLICIES[policy];
  const now = Date.now();
  const key = `${policy}:${subject}`;
  const row = await rowFor(ctx, key);
  const fresh = !row || now - row.windowStart > windowMs || (row.lockedUntil != null && row.lockedUntil <= now);
  const failures = fresh ? 1 : row.failures + 1;
  const next =
    failures >= max
      ? { failures: 0, windowStart: now, lockedUntil: now + lockMs }
      : { failures, windowStart: fresh ? now : row.windowStart, lockedUntil: undefined };
  if (row) await ctx.db.patch(row._id, next);
  else await ctx.db.insert("rateLimits", { key, ...next });
}
