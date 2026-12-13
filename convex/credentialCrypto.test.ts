/**
 * Phase 4: envelope encryption for stored CGM credentials.
 * Unit round-trips plus the full wiring: writes store ciphertext, the server getter
 * and the ingest credential query hand back plaintext, and the backfill converts
 * legacy rows idempotently.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import { decryptCredential, encryptCredential, isEncryptedCredential } from "./credentialCrypto";

const modules = import.meta.glob("./**/!(*.test).*s");

beforeAll(() => {
  // 32 zero bytes, base64 — a fixed test key (never a real one).
  process.env.CGM_CRED_KEY = Buffer.alloc(32).toString("base64");
  process.env.CONVEX_PATIENT_BACKEND_SECRET = "test-backend-secret";
});

describe("credentialCrypto", () => {
  it("round-trips, randomizes IVs, and passes legacy plaintext through", async () => {
    const cipher = await encryptCredential("hunter2!");
    expect(isEncryptedCredential(cipher)).toBe(true);
    expect(cipher).not.toContain("hunter2");
    expect(await decryptCredential(cipher)).toBe("hunter2!");
    // Fresh IV every time — identical plaintexts must not produce identical ciphertexts.
    expect(await encryptCredential("hunter2!")).not.toBe(cipher);
    // Dual-read: a legacy plaintext value is returned unchanged.
    expect(await decryptCredential("legacy-plain")).toBe("legacy-plain");
    expect(isEncryptedCredential("legacy-plain")).toBe(false);
  });

  it("rejects a tampered ciphertext instead of returning garbage", async () => {
    const cipher = await encryptCredential("secret");
    const tampered = cipher.slice(0, -4) + (cipher.endsWith("AAAA") ? "BBBB" : "AAAA");
    await expect(decryptCredential(tampered)).rejects.toThrow();
  });
});

describe("credential storage wiring", () => {
  async function seedUser(t: ReturnType<typeof convexTest>) {
    return await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert("users", { email: "cgm@x.com", passwordHash: "hash-cgm", createdAt: now, updatedAt: now });
    });
  }

  it("saveMyCredentials stores ciphertext; the server getter returns plaintext", async () => {
    const t = convexTest(schema, modules);
    const userId = await seedUser(t);
    await t.mutation(api.patientDexcomSecrets.saveMyCredentials, {
      userId,
      passwordHash: "hash-cgm",
      dexcomUsername: "mom@dex.com",
      dexcomPassword: "dex-pass-1",
      outsideUS: false,
    });
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("patientDexcomCredentials")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();
      expect(isEncryptedCredential(row!.dexcomPassword)).toBe(true);
      expect(row!.dexcomPassword).not.toContain("dex-pass-1");
    });
    const served = (await t.mutation(api.patientDexcomSecrets.getCredentialsForServer, {
      serverSecret: "test-backend-secret",
      userId,
      passwordHash: "hash-cgm",
    })) as { dexcomPassword: string };
    expect(served.dexcomPassword).toBe("dex-pass-1");
  });

  it("the ingest credential query decrypts for the cron (and dual-reads legacy rows)", async () => {
    const t = convexTest(schema, modules);
    const userId = await seedUser(t);
    // One encrypted row (via the real write path) …
    await t.mutation(api.patientLibreSecrets.saveMyCredentials, {
      userId,
      passwordHash: "hash-cgm",
      libreEmail: "mom@libre.com",
      librePassword: "libre-pass-1",
    });
    const enc = (await t.query(internal.cgmIngest.getCredsAndSession, { userId, provider: "libre" })) as {
      creds: { password: string } | null;
    };
    expect(enc.creds?.password).toBe("libre-pass-1");

    // … and one legacy plaintext row, exactly as prod holds today.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("patientLibreCredentials")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();
      await ctx.db.patch(row!._id, { librePassword: "legacy-libre-pass" });
    });
    const legacy = (await t.query(internal.cgmIngest.getCredsAndSession, { userId, provider: "libre" })) as {
      creds: { password: string } | null;
    };
    expect(legacy.creds?.password).toBe("legacy-libre-pass");
  });

  it("the backfill converts legacy rows once and is idempotent", async () => {
    const t = convexTest(schema, modules);
    const userId = await seedUser(t);
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("patientDexcomCredentials", {
        userId,
        dexcomUsername: "legacy@dex.com",
        dexcomPassword: "plain-dex",
        outsideUS: false,
        updatedAt: now,
        usernameKey: "legacy@dex.com",
      } as never);
    });
    const first = (await t.mutation(internal.credentialBackfill.encryptExisting, {})) as { converted: number; skipped: number };
    expect(first.converted).toBe(1);
    const second = (await t.mutation(internal.credentialBackfill.encryptExisting, {})) as { converted: number; skipped: number };
    expect(second.converted).toBe(0);
    expect(second.skipped).toBe(1);

    const status = (await t.query(internal.credentialBackfill.status, {})) as {
      dexcom: { total: number; encrypted: number; missingUsernameKey: number };
    };
    expect(status.dexcom).toEqual({ total: 1, encrypted: 1, missingUsernameKey: 0 });

    // And the converted row still serves the original password.
    const served = (await t.mutation(api.patientDexcomSecrets.getCredentialsForServer, {
      serverSecret: "test-backend-secret",
      userId,
      passwordHash: "hash-cgm",
    })) as { dexcomPassword: string };
    expect(served.dexcomPassword).toBe("plain-dex");
  });
});

describe("usernameKey backfill (Phase 9 / M4)", () => {
  it("fills legacy rows (normalized) so the shared-sensor index is complete, idempotently", async () => {
    const t = convexTest(schema, modules);
    const userId = await t.run(async (ctx) =>
      ctx.db.insert("users", { email: "legacy@x.com", passwordHash: "p", createdAt: 0, updatedAt: 0 }),
    );
    await t.run(async (ctx) => {
      await ctx.db.insert("patientDexcomCredentials", {
        userId,
        dexcomUsername: " Shared@Email.com ",
        dexcomPassword: "pw",
        outsideUS: false,
        updatedAt: 0,
      });
    });

    const res = await t.mutation(internal.credentialBackfill.backfillUsernameKeys, {});
    expect(res).toEqual({ filled: 1, total: 1 });
    const row = await t.run(async (ctx) => await ctx.db.query("patientDexcomCredentials").first());
    expect(row!.usernameKey).toBe("shared@email.com");

    const again = await t.mutation(internal.credentialBackfill.backfillUsernameKeys, {});
    expect(again.filled).toBe(0);
  });
});
