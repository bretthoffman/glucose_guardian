/**
 * Clerk session-JWT verification with node:crypto only — no jose.
 *
 * WHY NO LIBRARY: build.ts externalizes every dependency that isn't on its bundle
 * allowlist, and an externalized ESM-only package becomes a runtime `require()` that
 * crashes the whole Vercel function at init (jose@6 took the live api down exactly this
 * way on 2026-12-13; node-fetch needed a shim for the same reason). RS256 verification
 * is ~50 lines of node:crypto, which every runtime this project can land on supports.
 *
 * Verifies: structure, alg RS256, signature against the issuer's JWKS (fetched with the
 * platform fetch, cached per issuer, refreshed once on an unknown kid), iss allowlist,
 * aud, exp/nbf with small skew. Returns the subject, or null — never throws.
 */
import { createPublicKey, verify as cryptoVerify, type JsonWebKeyInput } from "node:crypto";

/** Structural JWK shape (the lib type isn't importable under this tsconfig's libs). */
type NodeJwk = { kty?: string; kid?: string; use?: string; [claim: string]: unknown };

const CLOCK_SKEW_S = 60;
const JWKS_TTL_MS = 60 * 60 * 1000;

interface Jwks {
  keys: (NodeJwk & { kid?: string; kty?: string; use?: string })[];
}

export type FetchJwks = (issuer: string) => Promise<Jwks>;

const defaultFetchJwks: FetchJwks = async (issuer) => {
  const res = await fetch(`${issuer}/.well-known/jwks.json`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`JWKS fetch ${res.status}`);
  return (await res.json()) as Jwks;
};

const jwksCache = new Map<string, { jwks: Jwks; fetchedAt: number }>();

function b64uJson(part: string): Record<string, unknown> | null {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function keyFor(
  issuer: string,
  kid: string | undefined,
  fetchJwks: FetchJwks,
): Promise<NodeJwk | null> {
  const pick = (jwks: Jwks) =>
    jwks.keys.find((k) => k.kty === "RSA" && (kid == null || k.kid === kid)) ?? null;
  const cached = jwksCache.get(issuer);
  if (cached && Date.now() - cached.fetchedAt < JWKS_TTL_MS) {
    const hit = pick(cached.jwks);
    if (hit) return hit;
    // Unknown kid on a fresh-ish cache: fall through to one refetch (key rotation).
  }
  try {
    const jwks = await fetchJwks(issuer);
    jwksCache.set(issuer, { jwks, fetchedAt: Date.now() });
    return pick(jwks);
  } catch {
    return cached ? pick(cached.jwks) : null;
  }
}

/** The token's verified subject, or null for anything invalid. Never throws. */
export async function verifyClerkJwt(
  token: string,
  issuers: readonly string[],
  audience: string,
  fetchJwks: FetchJwks = defaultFetchJwks,
): Promise<string | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;

  const header = b64uJson(h);
  const payload = b64uJson(p);
  if (!header || !payload) return null;
  if (header.alg !== "RS256") return null;

  const iss = payload.iss;
  if (typeof iss !== "string" || !issuers.includes(iss)) return null;

  const aud = payload.aud;
  const audOk = Array.isArray(aud) ? aud.includes(audience) : aud === audience;
  if (!audOk) return null;

  const now = Date.now() / 1000;
  if (typeof payload.exp !== "number" || payload.exp < now - CLOCK_SKEW_S) return null;
  if (typeof payload.nbf === "number" && payload.nbf > now + CLOCK_SKEW_S) return null;

  const sub = payload.sub;
  if (typeof sub !== "string" || sub.length === 0) return null;

  const jwk = await keyFor(iss, typeof header.kid === "string" ? header.kid : undefined, fetchJwks);
  if (!jwk) return null;

  try {
    const key = createPublicKey({ key: jwk, format: "jwk" } as JsonWebKeyInput);
    const ok = cryptoVerify(
      "sha256",
      Buffer.from(`${h}.${p}`),
      key,
      Buffer.from(s, "base64url"),
    );
    return ok ? sub : null;
  } catch {
    return null;
  }
}

/** Test hook: drop cached JWKS. */
export function clearJwksCacheForTests(): void {
  jwksCache.clear();
}
