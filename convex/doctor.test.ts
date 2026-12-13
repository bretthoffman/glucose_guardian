import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";

const modules = import.meta.glob("./**/!(*.test).*s");

const SECRET = "test-ingest-secret";
const CODE = "ABC123";

beforeEach(() => {
  vi.stubEnv("CONVEX_DOCTOR_INGEST_SECRET", SECRET);
  // Proposals schedule a push; fake timers let each test run it to completion instead of it
  // firing after the test has torn down.
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function makeProposal(overrides: Record<string, unknown> = {}) {
  return {
    id: "prop-1",
    proposedAt: new Date(2026, 6, 1).toISOString(),
    proposedByDoctorId: "doc-1",
    proposedByName: "Dr. Chen",
    note: "Reduce dinner I:C ratio.",
    carbRatio: 12,
    ...overrides,
  };
}

const baseSnapshotArgs = {
  serverSecret: SECRET,
  accessCode: CODE,
  profile: {
    childName: "Emma",
    diabetesType: "Type 1",
    dateOfBirth: "2014-06-15",
    carbRatio: 10,
    correctionFactor: 50,
    targetGlucose: 110,
  },
  glucoseReadings: [],
  insulinLog: [],
  foodLog: [],
  messages: [],
  syncedAt: new Date(2026, 6, 1).toISOString(),
};

describe("doctor.proposeOrder", () => {
  it("stores a proposal on a code that has no synced doc yet", async () => {
    const t = convexTest(schema, modules);
    const proposal = makeProposal();
    const returned = await t.mutation(api.doctor.proposeOrder, {
      serverSecret: SECRET,
      accessCode: CODE,
      proposal,
    });
    expect(returned).toEqual(proposal);

    const state = await t.query(api.doctor.getState, { serverSecret: SECRET, accessCode: CODE });
    expect(state?.therapyProposal).toEqual(proposal);
    expect(state?.therapyDecision).toBeUndefined();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  it("rejects a second proposal while one is pending (→ 409)", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.doctor.proposeOrder, {
      serverSecret: SECRET,
      accessCode: CODE,
      proposal: makeProposal({ id: "prop-1" }),
    });
    await expect(
      t.mutation(api.doctor.proposeOrder, {
        serverSecret: SECRET,
        accessCode: CODE,
        proposal: makeProposal({ id: "prop-2" }),
      }),
    ).rejects.toThrow(/PENDING_PROPOSAL_EXISTS/);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  it("rejects an invalid server secret", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(api.doctor.proposeOrder, {
        serverSecret: "wrong",
        accessCode: CODE,
        proposal: makeProposal(),
      }),
    ).rejects.toThrow(/Unauthorized/);
  });
});

describe("doctor proposal preservation across patient sync", () => {
  it("upsertFromSync does not clobber a pending proposal", async () => {
    const t = convexTest(schema, modules);
    // First a normal patient sync creates the doc.
    await t.mutation(api.doctor.upsertFromSync, baseSnapshotArgs);
    // Doctor proposes a change.
    const proposal = makeProposal();
    await t.mutation(api.doctor.proposeOrder, { serverSecret: SECRET, accessCode: CODE, proposal });
    // A later patient sync (which does a full replace) must keep the proposal.
    await t.mutation(api.doctor.upsertFromSync, {
      ...baseSnapshotArgs,
      messages: [
        { id: "m1", timestamp: "t", text: "hi", sender: "guardian" as const, read: true },
      ],
    });
    const state = await t.query(api.doctor.getState, { serverSecret: SECRET, accessCode: CODE });
    expect(state?.therapyProposal).toEqual(proposal);
    expect(state?.messages).toHaveLength(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  it("appendMessage does not clobber a pending proposal", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.doctor.upsertFromSync, baseSnapshotArgs);
    const proposal = makeProposal();
    await t.mutation(api.doctor.proposeOrder, { serverSecret: SECRET, accessCode: CODE, proposal });
    await t.mutation(api.doctor.appendMessage, {
      serverSecret: SECRET,
      accessCode: CODE,
      message: { id: "m2", timestamp: "t", text: "doc reply", sender: "doctor", read: false },
    });
    const state = await t.query(api.doctor.getState, { serverSecret: SECRET, accessCode: CODE });
    expect(state?.therapyProposal).toEqual(proposal);
    expect(state?.messages.some((m) => m.id === "m2")).toBe(true);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });
});

describe("doctor.decideOrder", () => {
  it("approves a pending proposal, clears it, and records the decision", async () => {
    const t = convexTest(schema, modules);
    const proposal = makeProposal();
    await t.mutation(api.doctor.proposeOrder, { serverSecret: SECRET, accessCode: CODE, proposal });

    const res = await t.mutation(api.doctor.decideOrder, {
      serverSecret: SECRET,
      accessCode: CODE,
      proposalId: proposal.id,
      status: "approved",
    });
    expect(res.applied).toBe(true);

    const state = await t.query(api.doctor.getState, { serverSecret: SECRET, accessCode: CODE });
    expect(state?.therapyProposal).toBeUndefined();
    expect(state?.therapyDecision?.proposalId).toBe(proposal.id);
    expect(state?.therapyDecision?.status).toBe("approved");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  it("is idempotent for a proposal that was already decided", async () => {
    const t = convexTest(schema, modules);
    const proposal = makeProposal();
    await t.mutation(api.doctor.proposeOrder, { serverSecret: SECRET, accessCode: CODE, proposal });
    await t.mutation(api.doctor.decideOrder, {
      serverSecret: SECRET,
      accessCode: CODE,
      proposalId: proposal.id,
      status: "declined",
    });
    const second = await t.mutation(api.doctor.decideOrder, {
      serverSecret: SECRET,
      accessCode: CODE,
      proposalId: proposal.id,
      status: "declined",
    });
    expect(second.applied).toBe(false);
    expect(second.alreadyDecided).toBe(true);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  it("lets a doctor propose again after a decision (clearing the stale decision)", async () => {
    const t = convexTest(schema, modules);
    const first = makeProposal({ id: "prop-1" });
    await t.mutation(api.doctor.proposeOrder, { serverSecret: SECRET, accessCode: CODE, proposal: first });
    await t.mutation(api.doctor.decideOrder, {
      serverSecret: SECRET,
      accessCode: CODE,
      proposalId: first.id,
      status: "approved",
    });

    const second = makeProposal({ id: "prop-2", carbRatio: 14 });
    await t.mutation(api.doctor.proposeOrder, { serverSecret: SECRET, accessCode: CODE, proposal: second });

    const state = await t.query(api.doctor.getState, { serverSecret: SECRET, accessCode: CODE });
    expect(state?.therapyProposal?.id).toBe("prop-2");
    expect(state?.therapyDecision).toBeUndefined();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });
});

describe("doctor.upsertFromSync profile", () => {
  it("accepts the per-meal dose overrides the app sends with each sync", async () => {
    const t = convexTest(schema, modules);
    // First sync for a code requires a profile that owns it (unknown codes are refused).
    await t.run(async (ctx) => {
      const uid = await ctx.db.insert("users", { email: "p@x.com", passwordHash: "ph", createdAt: 0, updatedAt: 0 });
      await ctx.db.insert("patientProfiles", {
        userId: uid, childName: "Emma", diabetesType: "type1", dateOfBirth: "2014-06-15", doctorCode: CODE, updatedAt: 0,
      } as never);
    });
    const doseSettingsByTime = { breakfast: { carbRatio: 8 }, dinner: { correctionFactor: 40 } };
    await t.mutation(api.doctor.upsertFromSync, {
      ...baseSnapshotArgs,
      profile: { ...baseSnapshotArgs.profile, doseSettingsByTime },
    });
    const state = await t.query(api.doctor.getState, { serverSecret: SECRET, accessCode: CODE });
    expect(state?.profile?.doseSettingsByTime).toEqual(doseSettingsByTime);
  });

  it("refuses a code no profile owns, counts it against the caller, and never mints a row", async () => {
    const t = convexTest(schema, modules);
    const result = await t.mutation(api.doctor.upsertFromSync, {
      ...baseSnapshotArgs,
      accessCode: "GUESS1",
      callerKey: "scanner",
    });
    expect(result).toEqual({ ok: false });
    await t.run(async (ctx) => {
      const states = await ctx.db.query("doctorPortalState").collect();
      expect(states).toHaveLength(0);
      const limits = await ctx.db.query("rateLimits").collect();
      expect(limits).toHaveLength(1);
      expect(limits[0].key).toBe("bridgeCode:scanner");
      expect(limits[0].failures).toBe(1);
    });
  });
});

describe("doctor portal photo", () => {
  it("uses the circle's shared child photo when the app sends none, and the app's when it does", async () => {
    const t = convexTest(schema, modules);
    const shared = "data:image/jpeg;base64," + "C".repeat(500);
    await t.run(async (ctx) => {
      const uid = await ctx.db.insert("users", { email: "p@x.com", passwordHash: "ph", createdAt: 0, updatedAt: 0 });
      await ctx.db.insert("patientProfiles", {
        userId: uid, childName: "Emma", diabetesType: "type1", dateOfBirth: "2014-06-15", doctorCode: CODE, sharedPhoto: shared, updatedAt: 0,
      } as never);
    });
    await t.mutation(api.doctor.upsertFromSync, baseSnapshotArgs);
    let state = await t.query(api.doctor.getState, { serverSecret: SECRET, accessCode: CODE });
    expect(state?.profile.photoDataUri).toBe(shared);
    const sent = "data:image/jpeg;base64,DDDD";
    await t.mutation(api.doctor.upsertFromSync, { ...baseSnapshotArgs, profile: { ...baseSnapshotArgs.profile, photoDataUri: sent } });
    state = await t.query(api.doctor.getState, { serverSecret: SECRET, accessCode: CODE });
    expect(state?.profile.photoDataUri).toBe(sent);
  });
});
