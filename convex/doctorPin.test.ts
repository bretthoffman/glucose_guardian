/**
 * Phase 6 / F8: server-verified portal PIN — scrypt digests, legacy-hash upgrade on first
 * verify, and the per-doctor throttle (5 wrong → 15 min lock).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

const modules = import.meta.glob("./**/!(*.test).*s");

const SECRET = "test-doctor-api-secret";

beforeAll(() => {
  process.env.CONVEX_DOCTOR_API_SECRET = SECRET;
});

/** Mirror of the browser's legacy 32-bit hash (and the server-side replica). */
function legacyHash(pin: string): string {
  let h = 0;
  for (let i = 0; i < pin.length; i++) h = (h * 31 + pin.charCodeAt(i)) | 0;
  return `h${h}`;
}

async function seedDoctor(t: ReturnType<typeof convexTest>, pinHash?: string): Promise<Id<"doctorAccounts">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("doctorAccounts", {
      email: "doc@clinic.org",
      displayName: "Dr. Rivera",
      pinHash,
      createdAt: now,
      updatedAt: now,
    } as never);
  });
}

describe("portal PIN, server-verified", () => {
  it("verifies a legacy-hash account from the raw pin and upgrades it to an scrypt digest", async () => {
    const t = convexTest(schema, modules);
    const doctorId = await seedDoctor(t, legacyHash("4321"));

    const wrong = await t.action(api.doctorAuthActions.verifyPinSecure, {
      serverSecret: SECRET,
      doctorId,
      pin: "0000",
    });
    expect(wrong).toMatchObject({ valid: false, hasPin: true });

    const right = await t.action(api.doctorAuthActions.verifyPinSecure, {
      serverSecret: SECRET,
      doctorId,
      pin: "4321",
    });
    expect(right).toMatchObject({ valid: true, hasPin: true });

    await t.run(async (ctx) => {
      const row = await ctx.db.get(doctorId);
      expect(row!.pinHash).toBeUndefined();
      expect(row!.pinDigest).toMatch(/^scrypt\$/);
    });

    // The digest now verifies the same pin (and still rejects a wrong one).
    const again = await t.action(api.doctorAuthActions.verifyPinSecure, { serverSecret: SECRET, doctorId, pin: "4321" });
    expect(again.valid).toBe(true);
    const bad = await t.action(api.doctorAuthActions.verifyPinSecure, { serverSecret: SECRET, doctorId, pin: "9999" });
    expect(bad.valid).toBe(false);
  });

  it("still accepts the legacy browser hash from bundles mid-rollout", async () => {
    const t = convexTest(schema, modules);
    const doctorId = await seedDoctor(t, legacyHash("2468"));
    const r = await t.action(api.doctorAuthActions.verifyPinSecure, {
      serverSecret: SECRET,
      doctorId,
      legacyPinHash: legacyHash("2468"),
    });
    expect(r).toMatchObject({ valid: true, hasPin: true });
  });

  it("locks after five wrong attempts and reports retryAfterMs", async () => {
    const t = convexTest(schema, modules);
    const doctorId = await seedDoctor(t, legacyHash("1111"));
    for (let i = 0; i < 5; i++) {
      const r = await t.action(api.doctorAuthActions.verifyPinSecure, { serverSecret: SECRET, doctorId, pin: "0000" });
      expect(r.valid).toBe(false);
    }
    const locked = await t.action(api.doctorAuthActions.verifyPinSecure, {
      serverSecret: SECRET,
      doctorId,
      pin: "1111", // even the RIGHT pin is refused while locked
    });
    expect(locked.valid).toBe(false);
    expect(locked.retryAfterMs ?? 0).toBeGreaterThan(0);
  });

  it("setPinSecure stores a digest, rejects malformed pins, and reports no-pin accounts", async () => {
    const t = convexTest(schema, modules);
    const doctorId = await seedDoctor(t, undefined);

    const none = await t.action(api.doctorAuthActions.verifyPinSecure, { serverSecret: SECRET, doctorId, pin: "1234" });
    expect(none).toMatchObject({ valid: false, hasPin: false });

    const badShape = await t.action(api.doctorAuthActions.setPinSecure, { serverSecret: SECRET, doctorId, pin: "abc" });
    expect(badShape.ok).toBe(false);

    const ok = await t.action(api.doctorAuthActions.setPinSecure, { serverSecret: SECRET, doctorId, pin: "123456" });
    expect(ok.ok).toBe(true);
    const r = await t.action(api.doctorAuthActions.verifyPinSecure, { serverSecret: SECRET, doctorId, pin: "123456" });
    expect(r.valid).toBe(true);
  });
});
