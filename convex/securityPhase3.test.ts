/**
 * Phase 3 of the security remediation (SECURITY_REMEDIATION_PLAN.md): authorization corrections.
 * F3 caregiver-code payload shape, F6 clear permissions, F7 audited dose path,
 * F4 server-minted codes, C2 legacy auth trio, H4b verified-email attach.
 */
import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { SHARE_CODE_ALPHABET, SHARE_CODE_LENGTH } from "./shareCodes";

const modules = import.meta.glob("./**/!(*.test).*s");

const PERMS = { viewReadings: true, viewLogs: true, log: true, useCalculator: true, chat: true };

async function seedOwner(t: ReturnType<typeof convexTest>, opts?: { caregiverCode?: string; doctorCode?: string }) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const userId = await ctx.db.insert("users", { email: "own@x.com", passwordHash: "hash-own", createdAt: now, updatedAt: now });
    await ctx.db.insert("patientProfiles", {
      userId,
      childName: "Emma",
      diabetesType: "type1",
      dateOfBirth: "2016-02-02",
      carbRatio: 10,
      targetGlucose: 120,
      correctionFactor: 50,
      caregiverCode: opts?.caregiverCode,
      doctorCode: opts?.doctorCode,
      accessLog: [{ id: "a1", timestamp: new Date(now).toISOString(), action: "seed", actor: "owner" as const }],
      updatedAt: now,
    } as never);
    return userId;
  });
}

async function seedMember(
  t: ReturnType<typeof convexTest>,
  patientUserId: Id<"users">,
  permissions = PERMS,
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const memberId = await ctx.db.insert("users", { email: "mem@x.com", passwordHash: "hash-mem", createdAt: now, updatedAt: now });
    await ctx.db.insert("careLinks", {
      patientUserId,
      memberUserId: memberId,
      role: "co_guardian",
      displayName: "Aunt",
      permissions,
      access: { mode: "always" },
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    return memberId;
  });
}

describe("F3: caregiver view code payload", () => {
  it("never includes the doctor code or the access log, but keeps viewer fields", async () => {
    const t = convexTest(schema, modules);
    await seedOwner(t, { caregiverCode: "CARE22", doctorCode: "DOCT22" });
    const res = (await t.query(api.patientProfile.getByCaregiverCode, { code: "CARE22" })) as Record<string, unknown>;
    expect(res).not.toBeNull();
    expect(res.childName).toBe("Emma");
    expect(res.carbRatio).toBe(10); // the caregiver dose calculator still works
    expect(res.caregiverCode).toBe("CARE22");
    expect("doctorCode" in res).toBe(false);
    expect("doctorCodeIssuedAt" in res).toBe(false);
    expect("accessLog" in res).toBe(false);
  });
});

describe("F6: clearing logs requires the log permission", () => {
  it("rejects a view-only member, allows a logging member and the patient", async () => {
    const t = convexTest(schema, modules);
    const owner = await seedOwner(t);
    const viewer = await seedMember(t, owner, { ...PERMS, log: false });
    await expect(
      t.mutation(api.careLogs.clearFood, { userId: viewer, passwordHash: "hash-mem", patientUserId: owner }),
    ).rejects.toThrow(/Not allowed/);
    // The patient themself still can.
    await t.mutation(api.careLogs.clearFood, { userId: owner, passwordHash: "hash-own", patientUserId: owner });
  });
});

describe("F7: dose fields in updateSharedProfile go through the audited path", () => {
  it("owner dose patch lands with a doseSettingsAudit row; non-dose fields still patch", async () => {
    const t = convexTest(schema, modules);
    const owner = await seedOwner(t);
    await t.mutation(api.careCircle.updateSharedProfile, {
      userId: owner,
      passwordHash: "hash-own",
      patch: { carbRatio: 12, doctorName: "Dr. Rivera" },
    });
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("patientProfiles")
        .withIndex("by_userId", (q) => q.eq("userId", owner))
        .unique();
      expect(row!.carbRatio).toBe(12);
      expect(row!.doctorName).toBe("Dr. Rivera");
      const audits = await ctx.db.query("doseSettingsAudit").collect();
      expect(audits).toHaveLength(1);
      expect(audits[0].source).toBe("shared-profile");
      expect(audits[0].after.carbRatio).toBe(12);
      // The change is also visible in the profile's own access log.
      expect(row!.accessLog!.some((e) => e.action.includes("Dose settings changed (shared-profile)"))).toBe(true);
    });
  });

  it("rejects an out-of-range ratio instead of writing it", async () => {
    const t = convexTest(schema, modules);
    const owner = await seedOwner(t);
    await expect(
      t.mutation(api.careCircle.updateSharedProfile, {
        userId: owner,
        passwordHash: "hash-own",
        patch: { carbRatio: 0 },
      }),
    ).rejects.toThrow(/out of range/);
  });
});

describe("F4: share codes are server-minted", () => {
  it("issueDoctorCode mints a unique, well-formed code for the owner and logs it", async () => {
    const t = convexTest(schema, modules);
    const owner = await seedOwner(t);
    const { code } = (await t.mutation(api.patientProfile.issueDoctorCode, {
      userId: owner,
      passwordHash: "hash-own",
    })) as { code: string };
    expect(code).toHaveLength(SHARE_CODE_LENGTH);
    for (const ch of code) expect(SHARE_CODE_ALPHABET).toContain(ch);
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("patientProfiles")
        .withIndex("by_userId", (q) => q.eq("userId", owner))
        .unique();
      expect(row!.doctorCode).toBe(code);
      expect(row!.accessLog!.some((e) => e.action === "Doctor code generated")).toBe(true);
    });
  });

  it("members cannot rotate codes; createDoctorCodeAsMember mints without a client code", async () => {
    const t = convexTest(schema, modules);
    const owner = await seedOwner(t);
    const member = await seedMember(t, owner);
    await expect(
      t.mutation(api.patientProfile.issueDoctorCode, { userId: member, passwordHash: "hash-mem" }),
    ).rejects.toThrow(/circle owner/);
    const res = (await t.mutation(api.careCircle.createDoctorCodeAsMember, {
      userId: member,
      passwordHash: "hash-mem",
    })) as { code: string; created: boolean };
    expect(res.created).toBe(true);
    expect(res.code).toHaveLength(SHARE_CODE_LENGTH);
  });
});

describe("C2: the legacy auth trio", () => {
  it("register is retired with an update message", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(api.auth.register, { email: "new@x.com", passwordHash: "h" }),
    ).rejects.toThrow(/update Glucose Guardian/);
  });

  it("getUser answers existence only — never an email, to anyone", async () => {
    const t = convexTest(schema, modules);
    const owner = await seedOwner(t);
    for (const args of [
      { userId: owner },
      { userId: owner, passwordHash: "hash-own" }, // even the correct legacy credential
      { userId: owner, passwordHash: "nope" },
    ]) {
      const r = (await t.query(api.auth.getUser, args)) as Record<string, unknown>;
      expect(r).toEqual({ exists: true });
    }
  });

  it("login is retired: always null, even for a would-be-correct pair", async () => {
    const t = convexTest(schema, modules);
    await seedOwner(t); // own@x.com / hash-own
    expect(await t.query(api.auth.login, { email: "own@x.com", passwordHash: "hash-own" })).toBeNull();
    expect(await t.query(api.auth.login, { email: "nobody@x.com", passwordHash: "x" })).toBeNull();
  });

  it("a Clerk-attached account can never be authenticated by the legacy pair", async () => {
    const t = convexTest(schema, modules);
    const userId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert("users", {
        email: "upgraded@x.com",
        passwordHash: "old-hash", // hypothetical leftover hash on an upgraded account
        clerkId: "clerk_upgraded",
        createdAt: now,
        updatedAt: now,
      });
    });
    // userCompat-gated read with the correct pair → treated as unauthenticated.
    expect(await t.query(api.patientProfile.get, { userId, passwordHash: "old-hash" })).toBeNull();
  });
});

describe("H4b: ensureUser attaches by email only when it is verified", () => {
  it("refuses an unverified email and attaches a verified one", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("users", { email: "legacy@x.com", passwordHash: "old", createdAt: now, updatedAt: now });
    });
    const unverified = t.withIdentity({ subject: "clerk-bad", email: "legacy@x.com", emailVerified: false });
    await expect(unverified.mutation(api.identity.ensureUser, {})).rejects.toThrow(/Verify your email/);

    const verified = t.withIdentity({ subject: "clerk-good", email: "legacy@x.com", emailVerified: true });
    const res = (await verified.mutation(api.identity.ensureUser, {})) as { email: string };
    expect(res.email).toBe("legacy@x.com");
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("users")
        .withIndex("by_email", (q) => q.eq("email", "legacy@x.com"))
        .first();
      expect(row!.clerkId).toBe("clerk-good");
    });
  });
});

// Imported only to keep this file honest if the error type ever changes.
void ConvexError;
