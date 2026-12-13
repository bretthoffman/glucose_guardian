/**
 * Keychain/Keystore-backed storage for credential-grade values (M9 in the security plan):
 * the legacy account {email, passwordHash} — a live bearer credential — and the caregiver
 * access-code session. AsyncStorage is a cleartext file that rides device backups; these
 * two belong in expo-secure-store (already a dependency — Clerk's token cache uses it).
 *
 * SecureStore key charset forbids "@", so each value gets a new name and a one-time,
 * idempotent migration from its old AsyncStorage key on first read.
 *
 * Availability beats purity for a medical app: if a device's keystore write fails, the
 * value stays in AsyncStorage (exactly as before this change) and migration retries on
 * the next launch — a family is never signed out by a hardening step.
 */
import * as SecureStore from "expo-secure-store";
import AsyncStorage from "@react-native-async-storage/async-storage";

export const SECURE_ACCOUNT_KEY = "gg_secure_account_v1";
export const SECURE_CAREGIVER_CODE_KEY = "gg_secure_caregiver_code_v1";

/** Read, preferring SecureStore; migrate a legacy AsyncStorage value on first touch. */
export async function secureGetWithMigration(secureKey: string, legacyKey: string): Promise<string | null> {
  try {
    const existing = await SecureStore.getItemAsync(secureKey);
    if (existing != null) return existing;
  } catch {
    /* keystore unavailable — fall through to legacy */
  }
  const legacy = await AsyncStorage.getItem(legacyKey).catch(() => null);
  if (legacy != null) {
    try {
      await SecureStore.setItemAsync(secureKey, legacy);
      await AsyncStorage.removeItem(legacyKey);
    } catch {
      /* keep the legacy copy; retry next launch */
    }
  }
  return legacy;
}

/** Write to SecureStore and clear any stale legacy copy; legacy fallback if the keystore fails. */
export async function secureSetAndClearLegacy(secureKey: string, legacyKey: string, value: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(secureKey, value);
    await AsyncStorage.removeItem(legacyKey).catch(() => {});
  } catch {
    await AsyncStorage.setItem(legacyKey, value).catch(() => {});
  }
}

/** Remove from both stores (sign-out paths). */
export async function secureRemoveBoth(secureKey: string, legacyKey: string): Promise<void> {
  await SecureStore.deleteItemAsync(secureKey).catch(() => {});
  await AsyncStorage.removeItem(legacyKey).catch(() => {});
}
