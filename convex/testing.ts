/**
 * TEST-ONLY seeding helpers for the convex-test suite.
 *
 * `internalMutation` is the point: internal functions are not callable from clients in
 * production — only the dashboard, deploy key, or other server functions can run them —
 * so shipping this file adds no public surface. The suite used to seed accounts through
 * the public `auth.register`, which Phase 3 retired; tests now seed here instead.
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";

export const seedLegacyUser = internalMutation({
  args: { email: v.string(), passwordHash: v.string() },
  handler: async (ctx, args) => {
    const now = Date.now();
    return await ctx.db.insert("users", {
      email: args.email.trim().toLowerCase(),
      passwordHash: args.passwordHash,
      createdAt: now,
      updatedAt: now,
    });
  },
});
