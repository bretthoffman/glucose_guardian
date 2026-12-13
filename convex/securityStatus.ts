/**
 * One-stop readout for the security-plan decision points (internal-only; run from the CLI):
 *
 *   npx convex run securityStatus:report
 *
 * D5 (Clerk migration sizing): how many accounts are Clerk-attached vs legacy-only.
 * D6 (legacy-auth sunset): how recently anything still authenticated with the legacy
 *     {userId, passwordHash} pair (users.lastLegacyAuthAt telemetry from Phase 2).
 * D4 (plaintext strip): credential encryption counts live in credentialBackfill:status.
 *
 * Returns COUNTS and age buckets only — never emails, names, or credential material.
 */
import { internalQuery } from "./_generated/server";

export const report = internalQuery({
  args: {},
  handler: async (ctx) => {
    const users = await ctx.db.query("users").collect();
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;

    let clerkAttached = 0;
    let legacyOnly = 0;
    let withLegacyHash = 0;
    const legacyAuthRecency = { last7d: 0, last30d: 0, older: 0, never: 0 };

    for (const u of users) {
      if (u.clerkId) clerkAttached++;
      else legacyOnly++;
      if (typeof u.passwordHash === "string" && u.passwordHash.length > 0) withLegacyHash++;
      const at = u.lastLegacyAuthAt;
      if (at == null) legacyAuthRecency.never++;
      else if (now - at <= 7 * DAY) legacyAuthRecency.last7d++;
      else if (now - at <= 30 * DAY) legacyAuthRecency.last30d++;
      else legacyAuthRecency.older++;
    }

    const profiles = await ctx.db.query("patientProfiles").collect();

    return {
      users: { total: users.length, clerkAttached, legacyOnly, withLegacyHash },
      /** How recently the legacy credential actually authenticated anything (mutations). */
      legacyAuthRecency,
      profiles: { total: profiles.length },
    };
  },
});
