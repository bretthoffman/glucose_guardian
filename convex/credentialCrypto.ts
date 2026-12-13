/**
 * Envelope encryption for stored CGM provider credentials (H3 in the security plan).
 *
 * AES-256-GCM under CGM_CRED_KEY (a Convex env var: 32 bytes, base64). The key never
 * leaves Convex: writes encrypt here, and the secret-gated server getters + the ingest
 * credential query decrypt here, so the api-server and cron see plaintext over their
 * existing trusted channels while the TABLE holds only ciphertext.
 *
 * Stored format: "enc:v1:<b64 iv>:<b64 ciphertext>". The prefix is what makes dual-read
 * safe during migration — `decryptCredential` passes anything without it straight
 * through, so legacy plaintext rows keep working until the backfill converts them, and
 * a missing key can never break an unmigrated row.
 *
 * KEY CUSTODY: losing CGM_CRED_KEY means encrypted rows are gone for good and those
 * families re-enter their CGM credentials. Keep a copy in a password manager.
 */
const PREFIX = "enc:v1:";

function toB64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fromB64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function importKey(): Promise<CryptoKey> {
  const b64 = process.env.CGM_CRED_KEY;
  if (!b64) throw new Error("CGM_CRED_KEY is not set");
  const raw = fromB64(b64.trim());
  if (raw.length !== 32) throw new Error("CGM_CRED_KEY must be 32 bytes, base64-encoded");
  return await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export function isEncryptedCredential(value: string): boolean {
  return value.startsWith(PREFIX);
}

export async function encryptCredential(plain: string): Promise<string> {
  const key = await importKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, key, new TextEncoder().encode(plain)),
  );
  return `${PREFIX}${toB64(iv)}:${toB64(ct)}`;
}

/** Decrypt a stored credential; legacy plaintext (no prefix) passes through unchanged. */
export async function decryptCredential(stored: string): Promise<string> {
  if (!isEncryptedCredential(stored)) return stored;
  const parts = stored.slice(PREFIX.length).split(":");
  if (parts.length !== 2) throw new Error("Malformed encrypted credential");
  const key = await importKey();
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromB64(parts[0]) },
    key,
    fromB64(parts[1]),
  );
  return new TextDecoder().decode(plain);
}
