/**
 * Flip-day tool for the Clerk dev→production migration (CLERK_PROD_MIGRATION.md step 5).
 *
 * Every `users.clerkId` today is a DEV-instance subject (user_… ids are per-instance).
 * After the flip, production sign-ins carry NEW subjects — if the old ids stayed,
 * `identity.ensureUser` would find no row by clerkId, see the email row already
 * "claimed" by the dev id, and mint a fresh ORPHAN row: the family's profile, logs and
 * codes would silently vanish from their view. Detaching first makes ensureUser's
 * attach-by-email path (verified-email-gated since Phase 3) re-claim every account on
 * first production sign-in.
 *
 * Internal-only and double-keyed on purpose: run it ONLY at the flip, after the
 * production instance is live and the dual-issuer window is deployed:
 *
 *   npx convex run clerkMigration:detachDevClerkIds '{"confirm":"DETACH-DEV-CLERK-IDS"}'
 *
 * Idempotent; returns counts only. NOTE: until users sign in again, rows sit detached —
 * run this as close to the OTA flip as possible (the runbook sequences it).
 */
import { ConvexError, v } from "convex/values";
import { internalMutation } from "./_generated/server";

export const detachDevClerkIds = internalMutation({
  args: { confirm: v.string() },
  handler: async (ctx, args) => {
    if (args.confirm !== "DETACH-DEV-CLERK-IDS") {
      throw new ConvexError('Pass {"confirm":"DETACH-DEV-CLERK-IDS"} to run this.');
    }
    const users = await ctx.db.query("users").collect();
    let detached = 0;
    for (const u of users) {
      if (u.clerkId) {
        await ctx.db.patch(u._id, { clerkId: undefined, updatedAt: Date.now() });
        detached++;
      }
    }
    return { detached, total: users.length };
  },
});
