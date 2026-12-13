/**
 * One-time nonces for in-app navigations that carry side-effect params — auto-sending
 * a chat prompt, popping the "Glucose Alert" dialog.
 *
 * The app's scheme is registered system-wide, so ANY link (iMessage, a web page) can
 * open routes with arbitrary params. Without a gate, `?prompt=` auto-sent attacker
 * text to the family's chat AI and `alertMsg` popped attacker wording inside a trusted
 * native dialog. In-app producers mint a nonce; destinations consume it exactly once.
 * External links can't know a fresh nonce, so at worst they PREFILL visible text —
 * nothing fires without a tap.
 *
 * Module-scoped by design: the set lives exactly as long as the JS runtime, which is
 * also the lifetime of any legitimate pending navigation.
 */
const minted = new Set<string>();

export function mintDeepLinkNonce(): string {
  const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  minted.add(nonce);
  // A handful of navigations can be in flight at once; anything beyond that is leak cleanup.
  if (minted.size > 20) {
    const oldest = minted.values().next().value;
    if (oldest) minted.delete(oldest);
  }
  return nonce;
}

/** True exactly once per minted nonce; false for absent, foreign, or replayed values. */
export function consumeDeepLinkNonce(nonce: string | undefined): boolean {
  if (!nonce || !minted.has(nonce)) return false;
  minted.delete(nonce);
  return true;
}
