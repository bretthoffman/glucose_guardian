/**
 * Server-side minting for the 6-char share codes (caregiver view code, doctor code).
 *
 * These are bearer credentials, so the server owns generation end to end: platform CSPRNG,
 * rejection sampling, and a uniqueness check against the live index — closing the two holes
 * client minting had (no uniqueness check anywhere, and `.first()` lookups silently picking
 * one family on a collision). Existing codes are untouched; this only governs new mints.
 */
import { ConvexError } from "convex/values";
import type { MutationCtx } from "./_generated/server";

/** Same no-ambiguity alphabet the app has always used (no I/O/0/1; 32 symbols = 5 bits/char). */
export const SHARE_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const SHARE_CODE_LENGTH = 6;

function randomShareCode(): string {
  const limit = Math.floor(256 / SHARE_CODE_ALPHABET.length) * SHARE_CODE_ALPHABET.length;
  let out = "";
  while (out.length < SHARE_CODE_LENGTH) {
    const bytes = new Uint8Array(SHARE_CODE_LENGTH + 8);
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      if (out.length >= SHARE_CODE_LENGTH) break;
      if (b >= limit) continue; // rejection sampling — stays unbiased if the alphabet changes
      out += SHARE_CODE_ALPHABET[b % SHARE_CODE_ALPHABET.length];
    }
  }
  return out;
}

/** Mint a code no profile already uses for the given slot. */
export async function mintUniqueShareCode(
  ctx: MutationCtx,
  kind: "caregiver" | "doctor",
): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = randomShareCode();
    const clash =
      kind === "caregiver"
        ? await ctx.db
            .query("patientProfiles")
            .withIndex("by_caregiverCode", (q) => q.eq("caregiverCode", code))
            .first()
        : await ctx.db
            .query("patientProfiles")
            .withIndex("by_doctorCode", (q) => q.eq("doctorCode", code))
            .first();
    if (!clash) return code;
  }
  // 8 misses in a 1.07e9 space means something is broken, not unlucky.
  throw new ConvexError("Couldn't mint a unique code — try again.");
}
