import { createHash } from "node:crypto";
import type { Request } from "express";

/**
 * Stable, non-reversible per-caller key for Convex-side rate limiting.
 * On Vercel the leftmost x-forwarded-for value is the platform-set client IP.
 * Hashed so no raw IP is ever stored in Convex.
 */
export function callerKeyFor(req: Request): string {
  const xff = req.headers["x-forwarded-for"];
  const first = Array.isArray(xff) ? xff[0] : xff;
  const raw = first?.split(",")[0]?.trim() || req.socket.remoteAddress || "unknown";
  return createHash("sha256").update(raw).digest("hex").slice(0, 32);
}
