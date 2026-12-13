import { mutation, query } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import { constantTimeEqual } from "./secretCompare";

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

export const login = query({
  args: {
    email: v.string(),
    passwordHash: v.string(),
  },
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    const user = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", email))
      .first();
    if (
      !user ||
      typeof user.passwordHash !== "string" ||
      user.passwordHash.length === 0 ||
      !constantTimeEqual(user.passwordHash, args.passwordHash)
    ) {
      return null;
    }
    return { userId: user._id, email: user.email };
  },
});

/**
 * Liveness probe for cold-start session restore ("does this row still exist"), which is all any
 * app bundle reads off it — every caller just truthiness-checks the result. It used to return the
 * email for ANY client-supplied userId, which made it a userId→email de-anonymization oracle.
 * Now: an authenticated caller (matching Clerk identity, or the row's own legacy credential) gets
 * the email as before; everyone else learns only that the row exists.
 */
export const getUser = query({
  args: { userId: v.id("users"), passwordHash: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId);
    if (!user) return null;
    const identity = await ctx.auth.getUserIdentity();
    const viaClerk = !!identity && user.clerkId === identity.subject;
    const viaLegacy =
      typeof args.passwordHash === "string" &&
      args.passwordHash.length > 0 &&
      typeof user.passwordHash === "string" &&
      user.passwordHash.length > 0 &&
      constantTimeEqual(user.passwordHash, args.passwordHash);
    if (viaClerk || viaLegacy) return { email: user.email };
    return { exists: true as const };
  },
});
