/**
 * Caller identity + durable quotas for the public api endpoints (Phase 8 / H2).
 *
 * Every gated request is classified as exactly one of:
 *   - clerk: a Clerk session JWT in Authorization, signature-verified against the
 *     instance JWKS (issuers are code constants — both the current instance and the
 *     future production one, so the Clerk flip needs no change here);
 *   - code:  a live care/caregiver access code in X-Access-Code, validated against
 *     Convex (secret-gated — no public validity oracle) and cached for a minute;
 *   - anon:  neither — keyed by hashed client IP.
 *
 * The subject then consumes from a Convex-backed fixed-window quota (convex/apiQuota.ts)
 * BEFORE any paid LLM call or CGM credential proxy runs. Ceilings are anti-drain, not UX
 * limits; anonymous traffic currently shares the same generous ceilings and tightens in a
 * later pass once all bundles in the field send identity headers (each anon hit is logged
 * so adoption is measurable).
 *
 * Failure posture: if the quota backend itself is unreachable the gate fails OPEN with a
 * loud log — for a medical app, availability of chat/food help beats drain protection in
 * the rare window Convex is down.
 */
import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey } from "jose";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../../convex/_generated/api.js";
import { callerKeyFor } from "./caller-key";

/** Trusted Clerk issuers: current instance + the production one the migration will add. */
export const CLERK_ISSUERS = [
  "https://next-osprey-15.clerk.accounts.dev",
  "https://clerk.glucoseguardian.io",
] as const;

export type CallerIdentity =
  | { kind: "clerk"; subject: string }
  | { kind: "code"; code: string }
  | { kind: "anon"; ipKey: string };

const jwksByIssuer = new Map<string, JWTVerifyGetKey>();
function jwksFor(issuer: string): JWTVerifyGetKey {
  let jwks = jwksByIssuer.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
    jwksByIssuer.set(issuer, jwks);
  }
  return jwks;
}

async function verifyClerkToken(token: string): Promise<string | null> {
  try {
    const issuer = decodeJwt(token).iss;
    if (!issuer || !(CLERK_ISSUERS as readonly string[]).includes(issuer)) return null;
    const { payload } = await jwtVerify(token, jwksFor(issuer), {
      issuer,
      audience: "convex",
    });
    return typeof payload.sub === "string" && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}

/** Short cache so one chat burst doesn't re-validate the same code every message. */
const codeCache = new Map<string, { valid: boolean; expiresAt: number }>();
const CODE_CACHE_MS = 60_000;

function convexClient(): ConvexHttpClient | null {
  const url = process.env.CONVEX_URL?.trim();
  const secret = process.env.CONVEX_PATIENT_BACKEND_SECRET?.trim();
  if (!url || !secret) return null;
  return new ConvexHttpClient(url);
}

async function validateCode(code: string): Promise<boolean> {
  const cached = codeCache.get(code);
  if (cached && cached.expiresAt > Date.now()) return cached.valid;
  const client = convexClient();
  const secret = process.env.CONVEX_PATIENT_BACKEND_SECRET?.trim();
  if (!client || !secret) return false;
  try {
    const r = (await client.mutation(api.apiQuota.validateAccessCode, {
      serverSecret: secret,
      code,
    })) as { valid: boolean };
    codeCache.set(code, { valid: r.valid, expiresAt: Date.now() + CODE_CACHE_MS });
    return r.valid;
  } catch {
    return false;
  }
}

export interface IdentityDeps {
  verifyClerk: (token: string) => Promise<string | null>;
  validateCode: (code: string) => Promise<boolean>;
}

const defaultDeps: IdentityDeps = { verifyClerk: verifyClerkToken, validateCode };

export async function identifyCaller(req: Request, deps: IdentityDeps = defaultDeps): Promise<CallerIdentity> {
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    const subject = await deps.verifyClerk(auth.slice("Bearer ".length).trim());
    if (subject) return { kind: "clerk", subject };
  }
  const rawCode = req.headers["x-access-code"];
  const code = (Array.isArray(rawCode) ? rawCode[0] : rawCode)?.trim().toUpperCase();
  if (code && (await deps.validateCode(code))) return { kind: "code", code };
  return { kind: "anon", ipKey: callerKeyFor(req) };
}

export function subjectOf(id: CallerIdentity): string {
  if (id.kind === "clerk") return `clerk:${id.subject}`;
  if (id.kind === "code") return `code:${id.code}`;
  return `ip:${id.ipKey}`;
}

type QuotaPolicy = "llmChat" | "llmPhoto" | "llmLookup" | "predict" | "cgmConnect";

/**
 * Express gate: identify, consume quota, 429 when exhausted. Attaches the identity as
 * `req.callerIdentity` for downstream handlers.
 */
export function quotaGate(policy: QuotaPolicy) {
  return (req: Request, res: Response, next: NextFunction): void => {
    void (async () => {
      try {
        const identity = await identifyCaller(req);
        (req as Request & { callerIdentity?: CallerIdentity }).callerIdentity = identity;
        if (identity.kind === "anon") {
          // Adoption signal: once bundles in the field all send identity, anon traffic
          // here is only scanners — and the ceilings tighten.
          console.log(`[identity] anon ${req.method} ${req.path}`);
        }
        const client = convexClient();
        const secret = process.env.CONVEX_PATIENT_BACKEND_SECRET?.trim();
        if (client && secret) {
          const r = (await client.mutation(api.apiQuota.consume, {
            serverSecret: secret,
            policy,
            subject: subjectOf(identity),
          })) as { allowed: boolean; retryAfterMs?: number };
          if (!r.allowed) {
            res.status(429).json({
              error: "Too many requests right now. Please wait a bit and try again.",
              retryAfterMs: r.retryAfterMs,
            });
            return;
          }
        } else {
          console.error("[identity] quota backend not configured — failing open");
        }
        next();
      } catch (e) {
        console.error("[identity] quota check failed — failing open", e);
        next();
      }
    })();
  };
}
