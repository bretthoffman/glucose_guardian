import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";

const modules = import.meta.glob("./**/!(*.test).*s");
const SECRET = "test-doctor-secret";
afterEach(() => vi.unstubAllEnvs());

async function setupOwner(t: ReturnType<typeof convexTest>) {
  const owner = await t.mutation(internal.testing.seedLegacyUser, { email: "owner@example.com", passwordHash: "h-owner" });
  await t.mutation(api.patientProfile.replace, {
    userId: owner, passwordHash: "h-owner",
    profile: { childName: "Bella", parentName: "Mom", diabetesType: "type1", dateOfBirth: "2018-01-01" },
  });
  return owner;
}

const med = (clientId: string, over: Record<string, unknown> = {}) => ({
  clientId,
  timestamp: new Date().toISOString(),
  name: "Children's Tylenol",
  detail: "Acetaminophen 160 mg/5 mL",
  amount: "5 mL",
  reason: "Fever 101.2",
  source: "barcode" as const,
  ndc: "50580-170",
  ...over,
});

describe("medicine log", () => {
  it("an owner logs one; it comes back in listMedicine with the byline, and never in the dose log pool", async () => {
    const t = convexTest(schema, modules);
    const owner = await setupOwner(t);
    const auth = { userId: owner, passwordHash: "h-owner" };
    await t.mutation(api.careLogs.addMedicineLog, { ...auth, patientUserId: owner, entry: med("m_1") });
    const list = await t.query(api.careLogs.listMedicine, { ...auth, patientUserId: owner });
    expect(list).toHaveLength(1);
    expect(list?.[0]).toMatchObject({ id: "m_1", name: "Children's Tylenol", amount: "5 mL", reason: "Fever 101.2", authorName: "Mom" });
    // The calculator's pool (listLogs) is untouched by medicine.
    const logs = await t.query(api.careLogs.listLogs, { ...auth, patientUserId: owner });
    expect(logs?.insulinLog).toHaveLength(0);
    expect(logs?.foodLog).toHaveLength(0);
  });

  it("is idempotent on clientId, trims text, and needs a name", async () => {
    const t = convexTest(schema, modules);
    const owner = await setupOwner(t);
    const auth = { userId: owner, passwordHash: "h-owner", patientUserId: owner };
    await t.mutation(api.careLogs.addMedicineLog, { ...auth, entry: med("m_dup", { name: "  Motrin  ", amount: " " }) });
    await t.mutation(api.careLogs.addMedicineLog, { ...auth, entry: med("m_dup") });
    const rows = await t.run(async (ctx: any) => await ctx.db.query("careMedicineLogs").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Motrin");
    expect(rows[0].amount).toBeUndefined();
    await expect(t.mutation(api.careLogs.addMedicineLog, { ...auth, entry: med("m_blank", { name: "   " }) })).rejects.toThrow(/name/);
  });

  it("a caregiver code with the log grant can log and delete; one without it cannot", async () => {
    const t = convexTest(schema, modules);
    const owner = await setupOwner(t);
    const { code } = await t.mutation(api.careCircle.createAccessCode, {
      userId: owner, passwordHash: "h-owner", patientUserId: owner, label: "School nurse", kind: "caregiver",
      permissions: { viewReadings: true, viewLogs: true, log: true, useCalculator: false, chat: false },
    });
    await t.mutation(api.careLogs.addMedicineLogViaCode, { code, entry: med("m_nurse", { name: "Zyrtec", amount: "2.5 mL" }) });
    let viaCode = await t.query(api.careLogs.listMedicineViaCode, { code });
    expect(viaCode?.[0]).toMatchObject({ id: "m_nurse", name: "Zyrtec", authorName: "School nurse" });
    // The family sees the nurse's entry too.
    const family = await t.query(api.careLogs.listMedicine, { userId: owner, passwordHash: "h-owner", patientUserId: owner });
    expect(family?.[0]).toMatchObject({ id: "m_nurse", authorName: "School nurse" });

    await t.mutation(api.careLogs.deleteMedicineLogViaCode, { code, clientId: "m_nurse" });
    viaCode = await t.query(api.careLogs.listMedicineViaCode, { code });
    expect(viaCode).toHaveLength(0);

    const { code: viewOnly } = await t.mutation(api.careCircle.createAccessCode, {
      userId: owner, passwordHash: "h-owner", patientUserId: owner, label: "Grandpa", kind: "caregiver",
      permissions: { viewReadings: true, viewLogs: true, log: false, useCalculator: false, chat: false },
    });
    await expect(t.mutation(api.careLogs.addMedicineLogViaCode, { code: viewOnly, entry: med("m_no") })).rejects.toThrow(/cannot add logs/);
  });

  it("the owner can delete one", async () => {
    const t = convexTest(schema, modules);
    const owner = await setupOwner(t);
    const auth = { userId: owner, passwordHash: "h-owner", patientUserId: owner };
    await t.mutation(api.careLogs.addMedicineLog, { ...auth, entry: med("m_del") });
    await t.mutation(api.careLogs.deleteMedicineLog, { ...auth, clientId: "m_del" });
    expect(await t.query(api.careLogs.listMedicine, { userId: owner, passwordHash: "h-owner", patientUserId: owner })).toHaveLength(0);
  });

  it("reaches the doctor through getCareLogs, without the NDC", async () => {
    vi.stubEnv("CONVEX_DOCTOR_API_SECRET", SECRET);
    const t = convexTest(schema, modules);
    const owner = await setupOwner(t);
    await t.run(async (ctx: any) => {
      const p = await ctx.db.query("patientProfiles").withIndex("by_userId", (q: any) => q.eq("userId", owner)).unique();
      await ctx.db.patch(p._id, { doctorCode: "MEDTST" });
    });
    await t.mutation(api.careLogs.addMedicineLog, { userId: owner, passwordHash: "h-owner", patientUserId: owner, entry: med("m_doc") });
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 86_400_000).toISOString();
    const res = await t.query(api.doctorAccounts.getCareLogs, { serverSecret: SECRET, accessCode: "MEDTST", fromTimestamp: from, toTimestamp: to });
    expect(res.medicine).toHaveLength(1);
    expect(res.medicine[0]).toMatchObject({ id: "m_doc", name: "Children's Tylenol", amount: "5 mL", authorName: "Mom" });
    expect(res.medicine[0]).not.toHaveProperty("ndc");
  });
});
