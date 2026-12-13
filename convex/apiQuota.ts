/**
 * Durable quotas + caller validation for the api-server's public endpoints (Phase 8 / H2).
 *
 * The api's LLM-backed routes (/chat, food & medicine & lab photo analysis, /predict) and
 * the CGM credential proxies had no auth and no durable limiting: anyone with the hostname
 * could drain the OpenAI budget or launder Dexcom/Libre credential checks. The api now
 * identifies each caller (Clerk JWT / access code / anonymous IP-hash) and consumes from
 * these fixed-window quotas before doing paid or sensitive work.
 *
 * Ceilings are ANTI-DRAIN, not UX limits: sized so no real family ever notices (several
 * caregivers can share one clinic/school NAT, so anonymous ceilings start generous and
 * tighten in a later pass once bundles in the field all send identity headers).
 *
 * Secret-gated: only the api-server (CONVEX_PATIENT_BACKEND_SECRET) can call these.
 */
import { ConvexError, v } from "convex/values";
import { mutation } from "./_generated/server";
import { constantTimeEqual } from "./secretCompare";

function requirePatientBackendSecret(provided: string) {
  const expected = process.env.CONVEX_PATIENT_BACKEND_SECRET;
  if (!expected || !constantTimeEqual(provided, expected)) {
    throw new ConvexError("Unauthorized patient backend");
  }
}

export const API_QUOTAS = {
  /** Chat messages (one LLM call each). */
  llmChat: { max: 60, windowMs: 60 * 60 * 1000 },
  /** Photo analyses (vision calls: meal, medicine label, lab report). */
  llmPhoto: { max: 30, windowMs: 60 * 60 * 1000 },
  /** Food text lookups (may fall through to an LLM estimate). */
  llmLookup: { max: 90, windowMs: 60 * 60 * 1000 },
  /** Dose predictions. */
  predict: { max: 30, windowMs: 60 * 60 * 1000 },
  /** CGM provider sign-in proxies (credential-checking oracle — tightest). */
  cgmConnect: { max: 10, windowMs: 60 * 60 * 1000 },
} as const;

export type ApiQuotaPolicy = keyof typeof API_QUOTAS;

const policyValidator = v.union(
  v.literal("llmChat"),
  v.literal("llmPhoto"),
  v.literal("llmLookup"),
  v.literal("predict"),
  v.literal("cgmConnect"),
);

/** Count one request against `${policy}:${subject}`; fixed window over the rateLimits table. */
export const consume = mutation({
  args: { serverSecret: v.string(), policy: policyValidator, subject: v.string() },
  handler: async (ctx, args): Promise<{ allowed: boolean; retryAfterMs?: number }> => {
    requirePatientBackendSecret(args.serverSecret);
    const { max, windowMs } = API_QUOTAS[args.policy];
    const now = Date.now();
    const key = `${args.policy}:${args.subject}`;
    const row = await ctx.db
      .query("rateLimits")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    const fresh = !row || now - row.windowStart > windowMs;
    const count = fresh ? 1 : row.failures + 1; // `failures` doubles as the request count here
    if (!fresh && count > max) {
      return { allowed: false, retryAfterMs: row.windowStart + windowMs - now };
    }
    const next = { failures: count, windowStart: fresh ? now : row!.windowStart, lockedUntil: undefined };
    if (row) await ctx.db.patch(row._id, next);
    else await ctx.db.insert("rateLimits", { key, ...next });
    return { allowed: true };
  },
});

/**
 * Is this a live access code (8-char Care Circle code or legacy 6-char caregiver code)?
 * Secret-gated so it is NOT a public code-validity oracle; the api caches the answer
 * briefly, and a valid code becomes that caller's quota subject.
 */
export const validateAccessCode = mutation({
  args: { serverSecret: v.string(), code: v.string() },
  handler: async (ctx, args): Promise<{ valid: boolean }> => {
    requirePatientBackendSecret(args.serverSecret);
    const normalized = args.code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (normalized.length < 6 || normalized.length > 10) return { valid: false };
    const careCode = await ctx.db
      .query("careAccessCodes")
      .withIndex("by_code", (q) => q.eq("code", normalized))
      .first();
    if (careCode && careCode.status === "active") return { valid: true };
    const legacy = await ctx.db
      .query("patientProfiles")
      .withIndex("by_caregiverCode", (q) => q.eq("caregiverCode", normalized))
      .first();
    return { valid: !!legacy?.caregiverCode };
  },
});
