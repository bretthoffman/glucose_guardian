import { mutation, query } from "./_generated/server";
import { ConvexError, v } from "convex/values";

/**
 * RETIRED (Phase 3, D1): every current build signs up through Clerk, so this only ever served
 * pre-Clerk bundles — and as a public mutation it doubled as an email-enumeration oracle
 * ("Email already registered") and an unthrottled legacy-account mint. Old builds get a clear
 * message; nothing else calls this. Sign-IN for existing legacy accounts is untouched below.
 */
export const register = mutation({
  args: {
    email: v.string(),
    passwordHash: v.string(),
  },
  handler: async (): Promise<never> => {
    throw new ConvexError(
      "Creating an account needs the latest app. Please update Glucose Guardian from the App Store, then sign up there.",
    );
  },
});

/**
 * RETIRED (Phase 7 follow-up): every account is Clerk-attached and NO user row carries a
 * legacy passwordHash (securityStatus:report, 2026-12-13: 18/18 Clerk, 0 hashes, 0 legacy
 * auths ever), so this could not succeed for anyone — it only remained as an unthrottled
 * credential-testing oracle. It now answers exactly what a wrong password always answered,
 * without reading anything: pre-Clerk bundles show their normal "Incorrect email or
 * password" and the way in is updating the app. The signature stays so old bundles get
 * that answer instead of a crash.
 */
export const login = query({
  args: {
    email: v.string(),
    passwordHash: v.string(),
  },
  handler: async () => null,
});

/**
 * Liveness probe for cold-start session restore ("does this row still exist"), which is all any
 * app bundle has ever read off it — every caller truthiness-checks the result. It now answers
 * ONLY existence, for everyone: no email, no credential arm (Phase 7 follow-up — a signed-in
 * caller who wants their email uses identity.ensureUser). `passwordHash` stays in the validator
 * because bundles in the field still send it; it is ignored.
 */
export const getUser = query({
  args: { userId: v.id("users"), passwordHash: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId);
    if (!user) return null;
    return { exists: true as const };
  },
});
