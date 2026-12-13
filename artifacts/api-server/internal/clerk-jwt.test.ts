/**
 * Real-crypto tests for the no-dependency Clerk JWT verifier: an actual RSA keypair
 * signs actual tokens, and the JWKS "fetch" is injected.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createSign, generateKeyPairSync } from "node:crypto";
import { clearJwksCacheForTests, verifyClerkJwt, type FetchJwks } from "./clerk-jwt";

const ISSUER = "https://test.clerk.accounts.dev";
const AUD = "convex";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const { privateKey: strangerKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

const jwk = { ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "key-1", use: "sig" };
const fetchJwks: FetchJwks = async () => ({ keys: [jwk] as never });

function b64u(data: Buffer | string): string {
  return Buffer.from(data).toString("base64url");
}

function makeToken(
  claims: Record<string, unknown>,
  opts: { kid?: string; alg?: string; signWith?: typeof privateKey } = {},
): string {
  const header = { alg: opts.alg ?? "RS256", kid: opts.kid ?? "key-1", typ: "JWT" };
  const body = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(claims))}`;
  const signer = createSign("RSA-SHA256");
  signer.update(body);
  const sig = signer.sign(opts.signWith ?? privateKey);
  return `${body}.${b64u(sig)}`;
}

const now = () => Math.floor(Date.now() / 1000);
const goodClaims = () => ({ iss: ISSUER, aud: AUD, sub: "user_123", exp: now() + 300, nbf: now() - 10 });

beforeEach(() => clearJwksCacheForTests());

describe("verifyClerkJwt", () => {
  it("accepts a properly signed token and returns the subject", async () => {
    expect(await verifyClerkJwt(makeToken(goodClaims()), [ISSUER], AUD, fetchJwks)).toBe("user_123");
  });

  it("rejects a token signed by a different key", async () => {
    const forged = makeToken(goodClaims(), { signWith: strangerKey });
    expect(await verifyClerkJwt(forged, [ISSUER], AUD, fetchJwks)).toBeNull();
  });

  it("rejects wrong issuer, wrong audience, expiry, and future nbf", async () => {
    expect(await verifyClerkJwt(makeToken({ ...goodClaims(), iss: "https://evil.example" }), [ISSUER], AUD, fetchJwks)).toBeNull();
    expect(await verifyClerkJwt(makeToken({ ...goodClaims(), aud: "other" }), [ISSUER], AUD, fetchJwks)).toBeNull();
    expect(await verifyClerkJwt(makeToken({ ...goodClaims(), exp: now() - 600 }), [ISSUER], AUD, fetchJwks)).toBeNull();
    expect(await verifyClerkJwt(makeToken({ ...goodClaims(), nbf: now() + 600 }), [ISSUER], AUD, fetchJwks)).toBeNull();
  });

  it("rejects non-RS256 and malformed tokens outright", async () => {
    expect(await verifyClerkJwt(makeToken(goodClaims(), { alg: "HS256" }), [ISSUER], AUD, fetchJwks)).toBeNull();
    expect(await verifyClerkJwt("not-a-jwt", [ISSUER], AUD, fetchJwks)).toBeNull();
    expect(await verifyClerkJwt("a.b", [ISSUER], AUD, fetchJwks)).toBeNull();
  });

  it("accepts an audience ARRAY containing convex", async () => {
    expect(await verifyClerkJwt(makeToken({ ...goodClaims(), aud: ["convex", "x"] }), [ISSUER], AUD, fetchJwks)).toBe("user_123");
  });

  it("refetches a FRESH cache once when the kid is unknown (key rotation)", async () => {
    let calls = 0;
    const rotating: FetchJwks = async () => {
      calls++;
      return { keys: calls === 1 ? [] : ([jwk] as never) };
    };
    // Prime the cache with a key set that lacks our kid.
    expect(await verifyClerkJwt(makeToken(goodClaims()), [ISSUER], AUD, rotating)).toBeNull();
    expect(calls).toBe(1);
    // Cache is fresh but misses the kid → exactly one refetch finds the rotated key.
    expect(await verifyClerkJwt(makeToken(goodClaims()), [ISSUER], AUD, rotating)).toBe("user_123");
    expect(calls).toBe(2);
  });
});
