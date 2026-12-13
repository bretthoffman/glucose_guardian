import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import schema from "./schema";
import { isLocked, noteFailure, THROTTLE_POLICIES } from "./throttle";
import { constantTimeEqual } from "./secretCompare";

const modules = import.meta.glob("./**/!(*.test).*s");

describe("throttle", () => {
  it("locks a caller after the policy's max failures and unlocks after lockMs", async () => {
    const t = convexTest(schema, modules);
    const { max, lockMs } = THROTTLE_POLICIES.bridgeCode;

    await t.run(async (ctx) => {
      for (let i = 0; i < max - 1; i++) await noteFailure(ctx, "bridgeCode", "caller-a");
      expect(await isLocked(ctx, "bridgeCode", "caller-a")).toBe(false);

      await noteFailure(ctx, "bridgeCode", "caller-a");
      expect(await isLocked(ctx, "bridgeCode", "caller-a")).toBe(true);

      // Other callers and other policies are unaffected.
      expect(await isLocked(ctx, "bridgeCode", "caller-b")).toBe(false);
      expect(await isLocked(ctx, "trialRedeem", "caller-a")).toBe(false);

      // Simulate the lock expiring.
      const row = await ctx.db
        .query("rateLimits")
        .withIndex("by_key", (q) => q.eq("key", "bridgeCode:caller-a"))
        .unique();
      await ctx.db.patch(row!._id, { lockedUntil: Date.now() - 1 });
      expect(await isLocked(ctx, "bridgeCode", "caller-a")).toBe(false);

      // After an expired lock the window starts fresh: one failure does not re-lock.
      await noteFailure(ctx, "bridgeCode", "caller-a");
      expect(await isLocked(ctx, "bridgeCode", "caller-a")).toBe(false);
      void lockMs;
    });
  });

  it("no-ops without a subject (old api deploys send none)", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await noteFailure(ctx, "bridgeCode", undefined);
      expect(await isLocked(ctx, "bridgeCode", undefined)).toBe(false);
      const rows = await ctx.db.query("rateLimits").collect();
      expect(rows).toHaveLength(0);
    });
  });

  it("resets the window after windowMs so sparse failures never lock", async () => {
    const t = convexTest(schema, modules);
    const { windowMs } = THROTTLE_POLICIES.trialRedeem;
    await t.run(async (ctx) => {
      await noteFailure(ctx, "trialRedeem", "dr-x");
      const row = await ctx.db
        .query("rateLimits")
        .withIndex("by_key", (q) => q.eq("key", "trialRedeem:dr-x"))
        .unique();
      // Age the window past its length; the next failure starts over at 1.
      await ctx.db.patch(row!._id, { windowStart: Date.now() - windowMs - 1, failures: 9 });
      await noteFailure(ctx, "trialRedeem", "dr-x");
      const after = await ctx.db
        .query("rateLimits")
        .withIndex("by_key", (q) => q.eq("key", "trialRedeem:dr-x"))
        .unique();
      expect(after!.failures).toBe(1);
      expect(await isLocked(ctx, "trialRedeem", "dr-x")).toBe(false);
    });
  });
});

describe("constantTimeEqual", () => {
  it("matches string equality exactly", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "ab")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
    expect(constantTimeEqual("", "a")).toBe(false);
    const long = "s".repeat(512);
    expect(constantTimeEqual(long, long)).toBe(true);
    expect(constantTimeEqual(long, long.slice(0, -1) + "t")).toBe(false);
  });
});
