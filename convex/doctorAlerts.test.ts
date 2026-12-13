/**
 * Phase 9 / M2 — the alert scan is paginated and failure-isolated: a practice bigger than one
 * transaction still gets alerts, and one corrupt patient row cannot cost anyone else theirs.
 */
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "./schema";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

const modules = import.meta.glob("./**/!(*.test).*s");

type T = ReturnType<typeof convexTest>;

async function seedDoctor(t: T, email?: string): Promise<Id<"doctorAccounts">> {
  return await t.run(async (ctx) =>
    ctx.db.insert("doctorAccounts", {
      email: email ?? `d${Math.random()}@clinic.test`,
      displayName: "Dr. Test",
      createdAt: 0,
      updatedAt: 0,
    }),
  );
}

function reading(msAgo: number, value: number) {
  return { value, trend: "Flat", timestamp: new Date(Date.now() - msAgo).toISOString() };
}

/** Link a doctor to a code and give the code a portal snapshot whose latest reading is `latest`. */
async function seedPatient(
  t: T,
  doctorId: Id<"doctorAccounts">,
  code: string,
  latest: { value: number; trend: string; timestamp: string },
) {
  await t.run(async (ctx) => {
    await ctx.db.insert("doctorPatientLinks", { doctorId, accessCode: code, linkedAt: 0 });
    await ctx.db.insert("doctorPortalState", {
      accessCode: code,
      messages: [],
      profile: undefined,
      glucoseReadings: [latest],
    });
  });
}

const countAlerts = (t: T) => t.run(async (ctx) => (await ctx.db.query("doctorAlerts").collect()).length);

describe("paginated alert scan", () => {
  it("urgent low alerts every linked doctor once, then the cooldown holds", async () => {
    const t = convexTest(schema, modules);
    const d1 = await seedDoctor(t);
    const d2 = await seedDoctor(t);
    const code = "LOWKID01";
    await seedPatient(t, d1, code, reading(5 * 60_000, 48));
    await t.run(async (ctx) => {
      await ctx.db.insert("doctorPatientLinks", { doctorId: d2, accessCode: code, linkedAt: 0 });
    });

    const first = await t.mutation(internal.doctorAlerts.scanPage, { cursor: null, pageSize: 8 });
    expect(first.created).toHaveLength(2); // one per doctor
    expect(first.isDone).toBe(true);

    const again = await t.mutation(internal.doctorAlerts.scanPage, { cursor: null, pageSize: 8 });
    expect(again.created).toHaveLength(0); // cooldown
  });

  it("walks a practice larger than one page and terminates", async () => {
    const t = convexTest(schema, modules);
    for (let i = 0; i < 10; i++) {
      const d = await seedDoctor(t);
      await seedPatient(t, d, `CODE${String(i).padStart(4, "0")}`, reading(60_000, 45));
    }
    const p1 = await t.mutation(internal.doctorAlerts.scanPage, { cursor: null, pageSize: 8 });
    expect(p1.created).toHaveLength(8);
    expect(p1.isDone).toBe(false);
    const p2 = await t.mutation(internal.doctorAlerts.scanPage, { cursor: p1.continueCursor, pageSize: 8 });
    expect(p2.created).toHaveLength(2);
    expect(p2.isDone).toBe(true);
  });

  it("a corrupt patient row is skipped; everyone else on the page still alerts", async () => {
    const t = convexTest(schema, modules);
    const d = await seedDoctor(t);
    // Duplicate portal-state rows for one code make `.unique()` throw for that patient.
    await seedPatient(t, d, "DUPSTATE", reading(60_000, 44));
    await t.run(async (ctx) => {
      await ctx.db.insert("doctorPortalState", { accessCode: "DUPSTATE", messages: [] });
    });
    await seedPatient(t, d, "HEALTHY1", reading(60_000, 46));

    const res = await t.mutation(internal.doctorAlerts.scanPage, { cursor: null, pageSize: 8 });
    expect(res.created).toHaveLength(1);
    const kinds = await t.run(async (ctx) => await ctx.db.query("doctorAlerts").collect());
    expect(kinds[0].accessCode).toBe("HEALTHY1");
  });

  it("scanAndNotify crosses page boundaries (full cycle through the action)", async () => {
    const t = convexTest(schema, modules);
    for (let i = 0; i < 10; i++) {
      const d = await seedDoctor(t);
      await seedPatient(t, d, `ACT${String(i).padStart(5, "0")}`, reading(60_000, 43));
    }
    await t.action(internal.doctorAlerts.scanAndNotify, {});
    expect(await countAlerts(t)).toBe(10);
  });

  it("stale data alerts when the newest reading is older than the stale window", async () => {
    const t = convexTest(schema, modules);
    const d = await seedDoctor(t);
    await seedPatient(t, d, "STALEKID", reading(13 * 60 * 60_000, 120));
    const res = await t.mutation(internal.doctorAlerts.scanPage, { cursor: null, pageSize: 8 });
    expect(res.created).toHaveLength(1);
    const rows = await t.run(async (ctx) => await ctx.db.query("doctorAlerts").collect());
    expect(rows[0].kind).toBe("stale_data");
  });
});

describe("weekly digest reads in bounded steps", () => {
  it("digestForPatient computes the week from the durable store for one patient at a time", async () => {
    const t = convexTest(schema, modules);
    const d = await seedDoctor(t);
    const patientUserId = await t.run(async (ctx) =>
      ctx.db.insert("users", { email: "kid@x.com", passwordHash: "ph", createdAt: 0, updatedAt: 0 }),
    );
    await t.run(async (ctx) => {
      await ctx.db.insert("doctorPatientLinks", { doctorId: d, accessCode: "DIGEST01", patientUserId, linkedAt: 0 });
      await ctx.db.insert("doctorPortalState", {
        accessCode: "DIGEST01",
        messages: [],
        alertPreferences: { lowThreshold: 70, highThreshold: 180 },
      });
      const now = Date.now();
      for (const [msAgo, glucose] of [
        [3 * 60_000, 100],
        [8 * 60_000, 200], // above range
        [13 * 60_000, 120],
      ] as const) {
        await ctx.db.insert("patientGlucoseReadings", {
          userId: patientUserId,
          glucose,
          timestamp: new Date(now - msAgo).toISOString(),
          anomaly: { warning: false },
        });
      }
    });

    const links = await t.query(internal.doctorAlerts.digestLinksForDoctor, { doctorId: d });
    expect(links).toHaveLength(1);
    const row = await t.query(internal.doctorAlerts.digestForPatient, links[0]);
    expect(row.avg).toBe(140);
    expect(row.tir).toBe(67); // 2 of 3 in range
    expect(row.latest).toContain("100 mg/dL");
    expect(row.pending).toBe(false);
  });
});
