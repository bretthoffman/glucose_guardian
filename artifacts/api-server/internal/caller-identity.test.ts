import { describe, expect, it } from "vitest";
import type { Request } from "express";
import { identifyCaller, subjectOf, type IdentityDeps } from "./caller-identity";

function fakeReq(headers: Record<string, string>): Request {
  return {
    headers,
    socket: { remoteAddress: "203.0.113.9" },
  } as unknown as Request;
}

const deps: IdentityDeps = {
  verifyClerk: async (token) => (token === "good-jwt" ? "user_abc" : null),
  validateCode: async (code) => code === "NURSE123",
};

describe("identifyCaller", () => {
  it("prefers a verified Clerk bearer", async () => {
    const id = await identifyCaller(fakeReq({ authorization: "Bearer good-jwt", "x-access-code": "NURSE123" }), deps);
    expect(id).toEqual({ kind: "clerk", subject: "user_abc" });
    expect(subjectOf(id)).toBe("clerk:user_abc");
  });

  it("falls back to a validated access code (normalized)", async () => {
    const id = await identifyCaller(fakeReq({ "x-access-code": " nurse123 " }), deps);
    expect(id).toEqual({ kind: "code", code: "NURSE123" });
    expect(subjectOf(id)).toBe("code:NURSE123");
  });

  it("a bad token or bad code degrades to anonymous (hashed ip), never an error", async () => {
    for (const headers of [
      { authorization: "Bearer forged" },
      { "x-access-code": "WRONG1" },
      {},
    ]) {
      const id = await identifyCaller(fakeReq(headers as Record<string, string>), deps);
      expect(id.kind).toBe("anon");
      expect(subjectOf(id)).toMatch(/^ip:[0-9a-f]{32}$/);
      expect(subjectOf(id)).not.toContain("203.0.113.9"); // raw IP never leaves the box
    }
  });
});
