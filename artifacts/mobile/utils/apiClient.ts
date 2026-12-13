/**
 * fetch wrapper for calls to our api-server, attaching the caller's identity (Phase 8):
 *   - signed-in guardians: the Clerk session JWT (convex template) as a Bearer token;
 *   - access-code sessions: the code in X-Access-Code (set by AuthContext);
 *   - neither (signed out, token hiccup): the request still goes — the api runs
 *     anonymous callers under tighter durable quotas rather than rejecting them.
 *
 * Existing call sites keep building their full URLs; this only injects headers, so a
 * token failure can never break a feature that worked before.
 */
import { getClerkInstance } from "@clerk/clerk-expo";

let activeAccessCode: string | null = null;

/** AuthContext mirrors the live access-code session here (null outside one). */
export function setApiIdentityCode(code: string | null): void {
  activeAccessCode = code ? code.trim().toUpperCase() : null;
}

export async function apiFetch(url: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers as HeadersInit | undefined);
  if (!headers.has("Authorization")) {
    try {
      const token = await getClerkInstance().session?.getToken({ template: "convex" });
      if (token) headers.set("Authorization", `Bearer ${token}`);
    } catch {
      /* signed out or Clerk not ready — proceed anonymous */
    }
  }
  if (!headers.has("Authorization") && activeAccessCode) {
    headers.set("X-Access-Code", activeAccessCode);
  }
  return fetch(url, { ...init, headers });
}
