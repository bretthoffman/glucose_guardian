/**
 * Constant-time string equality for shared-secret and credential checks.
 * Convex's default runtime has no node:crypto, so this is a plain XOR
 * accumulator: time depends on the longer input's length, never on where
 * the first mismatching character sits.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}
