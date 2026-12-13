/**
 * Code-free patient routes (H6c in the security plan).
 *
 * The patient's access code is a bearer credential, and it used to BE the route param —
 * so every visit wrote it into browser history (and any synced-history surface). Links now
 * use an opaque random handle (`/p/<pid>/…`) mapped to the code in sessionStorage: nothing
 * secret in history, back/forward and same-tab refresh keep working, and the map dies with
 * the tab. A legacy `/patient/<code>` deep link still resolves — it is rewritten in place
 * with history.replaceState, so even that entry never persists with the code in it.
 *
 * A `/p/<pid>` link opened in a NEW tab (no map) lands on the patient list — the one
 * deliberate trade: cross-tab bookmarks of a specific patient degrade to the list.
 */
const STORE_KEY = "gg_doc_patient_routes";

function readMap(): Record<string, string> {
  try {
    return JSON.parse(sessionStorage.getItem(STORE_KEY) || "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

function writeMap(map: Record<string, string>): void {
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

function newPid(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The stable (per-tab) opaque handle for this code, minting one on first use. */
export function pidForCode(code: string): string {
  const map = readMap();
  for (const [pid, c] of Object.entries(map)) if (c === code) return pid;
  const pid = newPid();
  map[pid] = code;
  writeMap(map);
  return pid;
}

/** Resolve a route handle back to its access code (same tab only). */
export function codeForPid(pid: string): string | null {
  return readMap()[pid] ?? null;
}

/** Build a code-free patient path. */
export function patientPath(code: string, tab: string = "overview"): string {
  return `/p/${pidForCode(code)}/${tab}`;
}
