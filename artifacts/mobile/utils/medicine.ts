/**
 * Log Medicine helpers (pure). Medicine is context for the doctor ("why was she 280 at noon?"); it
 * is never an input to dose math, and nothing here suggests how much to give.
 */
import type { MedicineEntry } from "@/context/AuthContext";

/** One tap fills the name; the family still types how much was given. */
export const COMMON_MEDICINES = ["Tylenol", "Motrin", "Steroid", "Cough or cold", "Antibiotic", "Allergy"] as const;

export type RecentMedicine = { name: string; amount?: string; detail?: string };

/** The last few different medicines given (name + amount), newest first, for one-tap repeats. */
export function recentMedicines(log: MedicineEntry[], max = 4): RecentMedicine[] {
  const seen = new Set<string>();
  const out: RecentMedicine[] = [];
  const sorted = [...log].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  for (const m of sorted) {
    const key = `${m.name.trim().toLowerCase()}|${(m.amount ?? "").trim().toLowerCase()}`;
    if (!m.name.trim() || seen.has(key)) continue;
    seen.add(key);
    out.push({ name: m.name, ...(m.amount ? { amount: m.amount } : {}), ...(m.detail ? { detail: m.detail } : {}) });
    if (out.length >= max) break;
  }
  return out;
}

/** "5 mL · Fever 101.2" — the line under the name, or the detail when nothing else was typed. */
export function medicineSubtitle(m: Pick<MedicineEntry, "amount" | "reason" | "detail">): string {
  const parts = [m.amount?.trim(), m.reason?.trim()].filter((p): p is string => !!p);
  if (parts.length === 0 && m.detail) return m.detail;
  return parts.join(" · ");
}

/** "Tylenol 5 mL" — a short label for a chart marker or a report line. */
export function medicineLabel(m: Pick<MedicineEntry, "name" | "amount">): string {
  return [m.name.trim(), m.amount?.trim()].filter(Boolean).join(" ");
}

/** Entries whose time falls in [startMs, endMs). */
export function medicineInRange(log: MedicineEntry[], startMs: number, endMs: number): MedicineEntry[] {
  return log.filter((m) => {
    const t = Date.parse(m.timestamp);
    return Number.isFinite(t) && t >= startMs && t < endMs;
  });
}

export type MedicineLookup =
  | { found: true; source: "barcode" | "label"; name: string; detail?: string; ndc?: string }
  | { found: false };

/** Shape-check the scanner API's answer so a bad reply can never fill the form with junk. */
export function parseMedicineLookup(body: unknown): MedicineLookup {
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.found !== true || typeof b.name !== "string" || !b.name.trim()) return { found: false };
  return {
    found: true,
    source: b.source === "label" ? "label" : "barcode",
    name: b.name.trim().slice(0, 80),
    ...(typeof b.detail === "string" && b.detail.trim() ? { detail: b.detail.trim().slice(0, 120) } : {}),
    ...(typeof b.ndc === "string" && b.ndc ? { ndc: b.ndc.slice(0, 14) } : {}),
  };
}
