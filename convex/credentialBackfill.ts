/**
 * One-time migration of stored CGM credentials to envelope encryption (Phase 4).
 *
 * Internal-only: not callable from clients. Run from the CLI with the deploy key:
 *
 *   npx convex run credentialBackfill:status
 *   npx convex run credentialBackfill:encryptExisting
 *
 * Each plaintext password is encrypted, round-trip verified in memory, then patched.
 * Already-encrypted rows are skipped, so the run is idempotent. Neither function ever
 * returns or logs a credential value.
 */
import { internalMutation, internalQuery } from "./_generated/server";
import { decryptCredential, encryptCredential, isEncryptedCredential } from "./credentialCrypto";

export const status = internalQuery({
  args: {},
  handler: async (ctx) => {
    const dexcom = await ctx.db.query("patientDexcomCredentials").collect();
    const libre = await ctx.db.query("patientLibreCredentials").collect();
    return {
      dexcom: {
        total: dexcom.length,
        encrypted: dexcom.filter((r) => isEncryptedCredential(r.dexcomPassword)).length,
        missingUsernameKey: dexcom.filter((r) => !r.usernameKey).length,
      },
      libre: { total: libre.length, encrypted: libre.filter((r) => isEncryptedCredential(r.librePassword)).length },
    };
  },
});

/**
 * Phase 9 / M4: fill `usernameKey` on Dexcom credential rows that predate the field, so
 * `careCircle.findSharedSensorAccounts` can rely entirely on the `by_usernameKey` index.
 * Every write site already sets it; this is idempotent and touches nothing else.
 */
export const backfillUsernameKeys = internalMutation({
  args: {},
  handler: async (ctx) => {
    const dexcom = await ctx.db.query("patientDexcomCredentials").collect();
    let filled = 0;
    for (const row of dexcom) {
      if (row.usernameKey) continue;
      await ctx.db.patch(row._id, { usernameKey: row.dexcomUsername.trim().toLowerCase() });
      filled++;
    }
    return { filled, total: dexcom.length };
  },
});

export const encryptExisting = internalMutation({
  args: {},
  handler: async (ctx) => {
    let converted = 0;
    let skipped = 0;

    const dexcom = await ctx.db.query("patientDexcomCredentials").collect();
    for (const row of dexcom) {
      if (isEncryptedCredential(row.dexcomPassword)) {
        skipped++;
        continue;
      }
      const cipher = await encryptCredential(row.dexcomPassword);
      if ((await decryptCredential(cipher)) !== row.dexcomPassword) {
        throw new Error("Round-trip verification failed for a Dexcom row — nothing was written");
      }
      await ctx.db.patch(row._id, { dexcomPassword: cipher });
      converted++;
    }

    const libre = await ctx.db.query("patientLibreCredentials").collect();
    for (const row of libre) {
      if (isEncryptedCredential(row.librePassword)) {
        skipped++;
        continue;
      }
      const cipher = await encryptCredential(row.librePassword);
      if ((await decryptCredential(cipher)) !== row.librePassword) {
        throw new Error("Round-trip verification failed for a Libre row — nothing was written");
      }
      await ctx.db.patch(row._id, { librePassword: cipher });
      converted++;
    }

    return { converted, skipped };
  },
});
