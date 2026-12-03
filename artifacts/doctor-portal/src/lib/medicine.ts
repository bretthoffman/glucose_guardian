/**
 * Medicine given (the app's Logs → Add Entry → Medicine): Tylenol for a fever, a steroid, cough
 * syrup. Context for a rise with no meal behind it. Logged by the family or a caregiver; shown for
 * context only. Arrives on the server log feed as `medicine` and rides the snapshot as
 * `medicineLog` (not part of the generated PatientSnapshot type, so it is read here).
 */
import type { PatientSnapshot } from "@doctor-portal/api-client-react";

export interface MedicineLogEntry {
  id: string;
  timestamp: string;
  name: string;
  detail?: string;
  amount?: string;
  reason?: string;
  authorName?: string;
}

export type SnapshotWithMedicine = PatientSnapshot & { medicineLog?: MedicineLogEntry[] };

/** The patient's medicine entries (any order), tolerating snapshots and feeds without them. */
export function medicineOf(s: PatientSnapshot): MedicineLogEntry[] {
  const list = (s as SnapshotWithMedicine).medicineLog;
  return Array.isArray(list) ? list.filter((m) => m && typeof m.name === "string" && typeof m.timestamp === "string") : [];
}

/** "Tylenol 5 mL". */
export function medicineLabel(m: Pick<MedicineLogEntry, "name" | "amount">): string {
  return [m.name, m.amount].filter(Boolean).join(" ");
}
