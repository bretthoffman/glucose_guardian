import { describe, expect, it } from "vitest";
import { medicineInRange, medicineLabel, medicineSubtitle, parseMedicineLookup, recentMedicines } from "./medicine";

const m = (id: string, name: string, ts: string, extra: Record<string, string> = {}) => ({ id, name, timestamp: ts, ...extra });

describe("recentMedicines", () => {
  it("lists different medicines newest first, once each", () => {
    const log = [
      m("1", "Tylenol", "2026-12-01T10:00:00Z", { amount: "5 mL" }),
      m("2", "Zyrtec", "2026-12-02T07:00:00Z", { amount: "2.5 mL" }),
      m("3", "tylenol", "2026-12-02T20:00:00Z", { amount: "5 mL" }),
      m("4", "Tylenol", "2026-11-30T20:00:00Z", { amount: "7.5 mL" }),
    ];
    expect(recentMedicines(log)).toEqual([
      { name: "tylenol", amount: "5 mL" },
      { name: "Zyrtec", amount: "2.5 mL" },
      { name: "Tylenol", amount: "7.5 mL" },
    ]);
    expect(recentMedicines(log, 1)).toHaveLength(1);
  });
});

describe("labels", () => {
  it("joins what was typed, falling back to the scanned detail", () => {
    expect(medicineSubtitle({ amount: "5 mL", reason: "Fever 101.2" })).toBe("5 mL · Fever 101.2");
    expect(medicineSubtitle({ detail: "Acetaminophen 160 mg/5 mL" })).toBe("Acetaminophen 160 mg/5 mL");
    expect(medicineSubtitle({})).toBe("");
    expect(medicineLabel({ name: "Tylenol", amount: "5 mL" })).toBe("Tylenol 5 mL");
    expect(medicineLabel({ name: "Tylenol" })).toBe("Tylenol");
  });

  it("filters to a time range", () => {
    const log = [m("1", "A", "2026-12-02T10:00:00Z"), m("2", "B", "2026-12-03T10:00:00Z")];
    expect(medicineInRange(log, Date.parse("2026-12-02T00:00:00Z"), Date.parse("2026-12-03T00:00:00Z")).map((x) => x.id)).toEqual(["1"]);
  });
});

describe("parseMedicineLookup", () => {
  it("accepts a real match and trims it", () => {
    expect(parseMedicineLookup({ found: true, source: "barcode", name: " Motrin ", detail: "Ibuprofen 100 mg/5 mL", ndc: "50580-1" })).toEqual({
      found: true, source: "barcode", name: "Motrin", detail: "Ibuprofen 100 mg/5 mL", ndc: "50580-1",
    });
  });

  it("treats anything else as not found", () => {
    expect(parseMedicineLookup({ found: false })).toEqual({ found: false });
    expect(parseMedicineLookup({ found: true, name: "" })).toEqual({ found: false });
    expect(parseMedicineLookup(null)).toEqual({ found: false });
  });
});
