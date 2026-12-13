/**
 * Phase 8: durable quotas + code validation behind the api's public endpoints.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import schema from "./schema";
import { api } from "./_generated/api";
import { API_QUOTAS } from "./apiQuota";

const modules = import.meta.glob("./**/!(*.test).*s");
const SECRET = "test-backend-secret";

beforeAll(() => {
  process.env.CONVEX_PATIENT_BACKEND_SECRET = SECRET;
});

describe("apiQuota.consume", () => {
  it("allows up to the ceiling, then 429s with a retry hint, per subject", async () => {
    const t = convexTest(schema, modules);
    const { max } = API_QUOTAS.cgmConnect;
    for (let i = 0; i < max; i++) {
      const r = (await t.mutation(api.apiQuota.consume, {
        serverSecret: SECRET,
        policy: "cgmConnect",
        subject: "ip:attacker",
      })) as { allowed: boolean };
      expect(r.allowed).toBe(true);
    }
    const denied = (await t.mutation(api.apiQuota.consume, {
      serverSecret: SECRET,
      policy: "cgmConnect",
      subject: "ip:attacker",
    })) as { allowed: boolean; retryAfterMs?: number };
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs ?? 0).toBeGreaterThan(0);

    // Another subject and another policy are untouched.
    const other = (await t.mutation(api.apiQuota.consume, {
      serverSecret: SECRET,
      policy: "cgmConnect",
      subject: "clerk:family",
    })) as { allowed: boolean };
    expect(other.allowed).toBe(true);
  });

  it("resets after the window", async () => {
    const t = convexTest(schema, modules);
    const { max, windowMs } = API_QUOTAS.predict;
    for (let i = 0; i < max; i++) {
      await t.mutation(api.apiQuota.consume, { serverSecret: SECRET, policy: "predict", subject: "s" });
    }
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("rateLimits")
        .withIndex("by_key", (q) => q.eq("key", "predict:s"))
        .unique();
      await ctx.db.patch(row!._id, { windowStart: Date.now() - windowMs - 1 });
    });
    const r = (await t.mutation(api.apiQuota.consume, { serverSecret: SECRET, policy: "predict", subject: "s" })) as {
      allowed: boolean;
    };
    expect(r.allowed).toBe(true);
  });

  it("requires the server secret", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(api.apiQuota.consume, { serverSecret: "wrong", policy: "llmChat", subject: "s" }),
    ).rejects.toThrow(/Unauthorized/);
  });
});

describe("apiQuota.validateAccessCode", () => {
  it("accepts an active care code and a legacy caregiver code; rejects retired and garbage", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const now = Date.now();
      const userId = await ctx.db.insert("users", { email: "o@x.com", createdAt: now, updatedAt: now });
      const perms = { viewReadings: true, viewLogs: true, log: true, useCalculator: true, chat: true };
      await ctx.db.insert("careAccessCodes", {
        patientUserId: userId, code: "NURSE123", label: "Nurse", kind: "caregiver",
        permissions: perms, access: { mode: "always" }, status: "active", createdAt: now, updatedAt: now,
      } as never);
      await ctx.db.insert("careAccessCodes", {
        patientUserId: userId, code: "OLDCODE1", label: "Old", kind: "caregiver",
        permissions: perms, access: { mode: "always" }, status: "retired", createdAt: now, updatedAt: now,
      } as never);
      await ctx.db.insert("patientProfiles", {
        userId, childName: "Emma", diabetesType: "type1", dateOfBirth: "2016-01-01",
        caregiverCode: "LEGACY" as string, updatedAt: now,
      } as never);
    });
    const ok = async (code: string) =>
      ((await t.mutation(api.apiQuota.validateAccessCode, { serverSecret: SECRET, code })) as { valid: boolean }).valid;
    expect(await ok("NURSE123")).toBe(true);
    expect(await ok("nurse123")).toBe(true); // normalized
    expect(await ok("OLDCODE1")).toBe(false); // retired
    expect(await ok("LEGACY")).toBe(true); // legacy 6-char profile code
    expect(await ok("NOPE99")).toBe(false);
    expect(await ok("!!")).toBe(false);
  });
});
