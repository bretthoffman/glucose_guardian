/**
 * THE one write path for dose settings (§9: server-owned, every change audited).
 *
 * `applyDoseSettings` is the shared core behind `patientProfile.setDoseSettings` and the
 * dose fields of `careCircle.updateSharedProfile`: range validation, no-op short-circuit,
 * the patch itself, the profile's access-log entry, and the `doseSettingsAudit` row — so no
 * caller can change a ratio without all five happening together.
 *
 * Lives in its own module (not patientProfile.ts) because careCircle needs it too and
 * patientProfile already imports from careCircle — this breaks the cycle.
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";

export type DoseFields = {
  carbRatio?: number;
  targetGlucose?: number;
  correctionFactor?: number;
  doseSettingsByTime?: Doc<"patientProfiles">["doseSettingsByTime"];
};

export function doseOf(row: DoseFields | null | undefined): DoseFields {
  return {
    carbRatio: row?.carbRatio,
    targetGlucose: row?.targetGlucose,
    correctionFactor: row?.correctionFactor,
    doseSettingsByTime: row?.doseSettingsByTime,
  };
}

export function hasAnyDose(d: DoseFields): boolean {
  return d.carbRatio !== undefined || d.targetGlucose !== undefined || d.correctionFactor !== undefined || d.doseSettingsByTime !== undefined;
}

export function sameDose(a: DoseFields, b: DoseFields): boolean {
  return (
    a.carbRatio === b.carbRatio &&
    a.targetGlucose === b.targetGlucose &&
    a.correctionFactor === b.correctionFactor &&
    JSON.stringify(a.doseSettingsByTime ?? null) === JSON.stringify(b.doseSettingsByTime ?? null)
  );
}

export function auditValues(d: DoseFields) {
  return {
    ...(d.carbRatio !== undefined ? { carbRatio: d.carbRatio } : {}),
    ...(d.targetGlucose !== undefined ? { targetGlucose: d.targetGlucose } : {}),
    ...(d.correctionFactor !== undefined ? { correctionFactor: d.correctionFactor } : {}),
    hasTimeOverrides: d.doseSettingsByTime != null && Object.keys(d.doseSettingsByTime).length > 0,
  };
}

export const inRange = (n: number, lo: number, hi: number) => Number.isFinite(n) && n >= lo && n <= hi;

/** Validate, short-circuit, patch, access-log, audit — in one transaction. */
export async function applyDoseSettings(
  ctx: MutationCtx,
  row: Doc<"patientProfiles">,
  actorUserId: Id<"users">,
  after: DoseFields,
  source: string,
  appVersion?: string,
): Promise<{ changed: boolean }> {
  if (
    (after.carbRatio !== undefined && !inRange(after.carbRatio, 1, 500)) ||
    (after.targetGlucose !== undefined && !inRange(after.targetGlucose, 60, 300)) ||
    (after.correctionFactor !== undefined && !inRange(after.correctionFactor, 1, 1000))
  ) {
    throw new ConvexError("Dose settings are out of range.");
  }
  const before = doseOf(row);
  if (sameDose(before, after)) return { changed: false };
  const now = Date.now();
  const src = source.slice(0, 40);
  const fmt = (d: DoseFields) => `CR ${d.carbRatio ?? "—"} · Target ${d.targetGlucose ?? "—"} · ISF ${d.correctionFactor ?? "—"}`;
  const entry = {
    id: `dose-${now}`,
    timestamp: new Date(now).toISOString(),
    action: `Dose settings changed (${src}): ${fmt(before)} → ${fmt(after)}`,
    actor: (src.startsWith("doctor") || src === "treatment-proposal" ? "doctor" : "owner") as "owner" | "doctor",
  };
  await ctx.db.patch(row._id, {
    carbRatio: after.carbRatio,
    targetGlucose: after.targetGlucose,
    correctionFactor: after.correctionFactor,
    doseSettingsByTime: after.doseSettingsByTime,
    doseSettingsUpdatedAt: now,
    doseSettingsUpdatedBy: src,
    accessLog: [...(row.accessLog ?? []), entry].slice(-50),
    updatedAt: now,
  });
  await ctx.db.insert("doseSettingsAudit", {
    patientUserId: row.userId,
    actorUserId,
    kind: "changed",
    source: src,
    before: auditValues(before),
    after: auditValues(after),
    appVersion: appVersion?.slice(0, 60),
    at: now,
  });
  return { changed: true };
}
