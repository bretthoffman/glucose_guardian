import type { Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { doseSettingsByTime } from "./schema";
import { constantTimeEqual } from "./secretCompare";
import { isLocked, noteFailure } from "./throttle";

const doctorMessage = v.object({
  id: v.string(),
  timestamp: v.string(),
  text: v.string(),
  sender: v.union(v.literal("doctor"), v.literal("guardian")),
  read: v.boolean(),
});

const profile = v.object({
  childName: v.string(),
  parentName: v.optional(v.string()),
  caregiverPhone: v.optional(v.string()),
  diabetesType: v.string(),
  dateOfBirth: v.string(),
  weightLbs: v.optional(v.number()),
  doctorName: v.optional(v.string()),
  insulinTypes: v.optional(v.array(v.string())),
  carbRatio: v.optional(v.number()),
  targetGlucose: v.optional(v.number()),
  correctionFactor: v.optional(v.number()),
  photoDataUri: v.optional(v.string()),
  // The app sends these with every sync; without the field here Convex rejects the whole sync
  // (extra field) the moment a patient sets a per-meal override.
  doseSettingsByTime: v.optional(doseSettingsByTime),
});

const glucoseReading = v.object({
  value: v.number(),
  trend: v.string(),
  timestamp: v.string(),
});

const alertPreferences = v.object({
  lowThreshold: v.optional(v.number()),
  highThreshold: v.optional(v.number()),
  urgentLowThreshold: v.optional(v.number()),
  urgentHighThreshold: v.optional(v.number()),
});

const therapyProposal = v.object({
  id: v.string(),
  proposedAt: v.string(),
  proposedByDoctorId: v.string(),
  proposedByName: v.string(),
  note: v.string(),
  carbRatio: v.optional(v.number()),
  correctionFactor: v.optional(v.number()),
  targetGlucose: v.optional(v.number()),
});

const therapyDecision = v.object({
  proposalId: v.string(),
  status: v.union(v.literal("approved"), v.literal("declined")),
  decidedAt: v.string(),
});

const labA1c = v.object({
  value: v.number(),
  measuredAt: v.string(),
  enteredByDoctorId: v.string(),
  enteredByName: v.string(),
  enteredAt: v.string(),
});

type SettingsChange = {
  changedAt: string;
  carbRatio?: number;
  correctionFactor?: number;
  targetGlucose?: number;
};

const SETTINGS_HISTORY_MAX = 50;

/**
 * Append a change entry when the treatment ratios differ from the last recorded values (or seed the
 * first entry). Called on every sync so the history captures changes regardless of whether they
 * came from a doctor proposal the caregiver approved or an edit the caregiver made in the app.
 */
function nextSettingsHistory(
  existing: SettingsChange[] | undefined,
  profile: { carbRatio?: number; correctionFactor?: number; targetGlucose?: number },
  changedAt: string,
): SettingsChange[] {
  const history = existing ? [...existing] : [];
  const current = {
    carbRatio: profile.carbRatio,
    correctionFactor: profile.correctionFactor,
    targetGlucose: profile.targetGlucose,
  };
  const last = history[history.length - 1];
  const changed =
    !last ||
    last.carbRatio !== current.carbRatio ||
    last.correctionFactor !== current.correctionFactor ||
    last.targetGlucose !== current.targetGlucose;
  if (changed) history.push({ changedAt, ...current });
  return history.slice(-SETTINGS_HISTORY_MAX);
}

function requireIngestSecret(provided: string) {
  const expected = process.env.CONVEX_DOCTOR_INGEST_SECRET;
  if (!expected || !constantTimeEqual(provided, expected)) {
    throw new Error("Unauthorized doctor ingest");
  }
}

function generateDemoReadings(): { value: number; trend: string; timestamp: string }[] {
  const readings: { value: number; trend: string; timestamp: string }[] = [];
  const now = Date.now();
  const trends = [
    "Flat",
    "FortyFiveUp",
    "SingleUp",
    "FortyFiveDown",
    "Flat",
    "Flat",
    "SingleDown",
    "Flat",
  ];
  let bg = 118;
  for (let i = 288; i >= 0; i--) {
    bg += (Math.random() - 0.46) * 12;
    if (bg < 60) bg = 65 + Math.random() * 10;
    if (bg > 280) bg = 240 - Math.random() * 20;
    readings.push({
      value: Math.round(bg),
      trend: trends[Math.floor(Math.random() * trends.length)]!,
      timestamp: new Date(now - i * 5 * 60 * 1000).toISOString(),
    });
  }
  return readings;
}

const DEMO_CODE = "DEMO";

export const getState = query({
  args: { serverSecret: v.string(), accessCode: v.string(), callerKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    requireIngestSecret(args.serverSecret);
    // A locked caller reads the same `null` an unknown code produces — no oracle either way.
    if (await isLocked(ctx, "bridgeCode", args.callerKey)) return null;
    return await ctx.db
      .query("doctorPortalState")
      .withIndex("by_accessCode", (q) => q.eq("accessCode", args.accessCode))
      .unique();
  },
});

export const upsertFromSync = mutation({
  args: {
    serverSecret: v.string(),
    accessCode: v.string(),
    callerKey: v.optional(v.string()),
    profile: profile,
    glucoseReadings: v.array(glucoseReading),
    insulinLog: v.array(v.any()),
    foodLog: v.array(v.any()),
    messages: v.array(doctorMessage),
    alertPreferences: v.optional(alertPreferences),
    syncedAt: v.string(),
  },
  handler: async (ctx, args) => {
    requireIngestSecret(args.serverSecret);
    const { serverSecret: _s, callerKey, accessCode, ...rest } = args;
    if (await isLocked(ctx, "bridgeCode", callerKey)) return { ok: false as const };
    const existing = await ctx.db
      .query("doctorPortalState")
      .withIndex("by_accessCode", (q) => q.eq("accessCode", accessCode))
      .unique();
    // The circle's shared child photo (convex/profilePhoto.ts) is the portal photo when the app sends
    // none: it lives on the profile that owns this doctor code.
    const codeOwner = await ctx.db
      .query("patientProfiles")
      .withIndex("by_doctorCode", (q) => q.eq("doctorCode", accessCode))
      .first();
    // A code no profile owns and no state exists for is a guess, not a family —
    // refuse instead of minting a row for it, and count it against the caller.
    if (!existing && !codeOwner) {
      await noteFailure(ctx, "bridgeCode", callerKey);
      return { ok: false as const };
    }
    const doc = {
      accessCode,
      messages: rest.messages,
      // Only the phone holding the photo can send it; a co-guardian syncing the same child
      // without it must not wipe the one already stored.
      profile: {
        ...rest.profile,
        photoDataUri: rest.profile.photoDataUri ?? codeOwner?.sharedPhoto ?? existing?.profile?.photoDataUri,
      },
      glucoseReadings: rest.glucoseReadings,
      insulinLog: rest.insulinLog,
      foodLog: rest.foodLog,
      alertPreferences: rest.alertPreferences,
      // Preserve doctor-owned proposal/decision state — a patient sync must never clobber a
      // pending treatment proposal or the caregiver's last decision.
      therapyProposal: existing?.therapyProposal,
      therapyDecision: existing?.therapyDecision,
      // Grow the settings-change log when the ratios differ from the last recorded values.
      settingsHistory: nextSettingsHistory(existing?.settingsHistory, rest.profile, rest.syncedAt),
      labA1c: existing?.labA1c,
      syncedAt: rest.syncedAt,
    };
    if (existing) {
      await ctx.db.replace(existing._id, doc);
    } else {
      await ctx.db.insert("doctorPortalState", doc);
    }
    return { ok: true as const };
  },
});

export const appendMessage = mutation({
  args: {
    serverSecret: v.string(),
    accessCode: v.string(),
    callerKey: v.optional(v.string()),
    message: doctorMessage,
  },
  handler: async (ctx, args) => {
    requireIngestSecret(args.serverSecret);
    if (await isLocked(ctx, "bridgeCode", args.callerKey)) return { ok: false as const };
    const existing = await ctx.db
      .query("doctorPortalState")
      .withIndex("by_accessCode", (q) => q.eq("accessCode", args.accessCode))
      .unique();
    if (!existing) {
      const codeOwner = await ctx.db
        .query("patientProfiles")
        .withIndex("by_doctorCode", (q) => q.eq("doctorCode", args.accessCode))
        .first();
      if (!codeOwner) {
        await noteFailure(ctx, "bridgeCode", args.callerKey);
        return { ok: false as const };
      }
    }
    if (args.message.sender === "doctor") {
      // Guardian hears about care-team messages even with the app closed ("doctor" push category).
      const preview = args.message.text.trim();
      await ctx.scheduler.runAfter(0, internal.push.notifyDoctor, {
        accessCode: args.accessCode,
        title: "New message from your care team",
        body: preview.length > 140 ? preview.slice(0, 137) + "…" : preview || "Tap to read.",
        data: { kind: "doctor_message" },
      });
    }
    if (existing) {
      const messages = [...existing.messages, args.message];
      await ctx.db.replace(existing._id, {
        accessCode: existing.accessCode,
        messages,
        profile: existing.profile,
        glucoseReadings: existing.glucoseReadings,
        insulinLog: existing.insulinLog,
        foodLog: existing.foodLog,
        alertPreferences: existing.alertPreferences,
        therapyProposal: existing.therapyProposal,
        therapyDecision: existing.therapyDecision,
        settingsHistory: existing.settingsHistory,
        labA1c: existing.labA1c,
        syncedAt: existing.syncedAt,
      });
    } else {
      await ctx.db.insert("doctorPortalState", {
        accessCode: args.accessCode,
        messages: [args.message],
      });
    }
    return { ok: true as const };
  },
});

/**
 * Store a doctor-proposed treatment change. At most one proposal may be pending per access code;
 * a second proposal while one is still awaiting a caregiver decision throws so the api-server can
 * return HTTP 409. Creating a new proposal clears any stale prior decision.
 */
export const proposeOrder = mutation({
  args: {
    serverSecret: v.string(),
    accessCode: v.string(),
    proposal: therapyProposal,
  },
  handler: async (ctx, args) => {
    requireIngestSecret(args.serverSecret);
    const existing = await ctx.db
      .query("doctorPortalState")
      .withIndex("by_accessCode", (q) => q.eq("accessCode", args.accessCode))
      .unique();

    if (existing?.therapyProposal) {
      throw new Error("PENDING_PROPOSAL_EXISTS");
    }

    if (existing) {
      await ctx.db.patch(existing._id, {
        therapyProposal: args.proposal,
        therapyDecision: undefined,
      });
    } else {
      await ctx.db.insert("doctorPortalState", {
        accessCode: args.accessCode,
        messages: [],
        therapyProposal: args.proposal,
      });
    }

    // Log only a real account id — a malformed one would fail the insert and, with it, the
    // proposal the caregiver is waiting on.
    const doctorId = ctx.db.normalizeId("doctorAccounts", args.proposal.proposedByDoctorId);
    if (doctorId) {
      await ctx.db.insert("doctorAccessLogs", {
        doctorId,
        accessCode: args.accessCode,
        action: "proposed_change",
        createdAt: Date.now(),
      });
    }

    // Proposals need a decision — surface them even with the app closed ("doctor" push category).
    await ctx.scheduler.runAfter(0, internal.push.notifyDoctor, {
      accessCode: args.accessCode,
      title: `${args.proposal.proposedByName} proposed a treatment change`,
      body: "Review and approve or decline it in the app.",
      data: { kind: "treatment_proposal" },
    });

    return args.proposal;
  },
});

/**
 * Record the caregiver's decision on the pending proposal. Idempotent: matches on `proposalId`,
 * so a duplicate submit (e.g. double-tap or a retry) is a no-op. Clears the pending proposal and
 * stamps the outcome for the doctor portal to read.
 */
export const decideOrder = mutation({
  args: {
    serverSecret: v.string(),
    accessCode: v.string(),
    callerKey: v.optional(v.string()),
    proposalId: v.string(),
    status: v.union(v.literal("approved"), v.literal("declined")),
  },
  handler: async (ctx, args) => {
    requireIngestSecret(args.serverSecret);
    if (await isLocked(ctx, "bridgeCode", args.callerKey)) {
      return { applied: false as const, alreadyDecided: false };
    }
    const existing = await ctx.db
      .query("doctorPortalState")
      .withIndex("by_accessCode", (q) => q.eq("accessCode", args.accessCode))
      .unique();

    if (!existing) {
      // Unknown code: count the guess. (A known code with a stale proposal id below is a
      // legitimate caller racing a decision, so only this branch counts against the caller.)
      await noteFailure(ctx, "bridgeCode", args.callerKey);
      return { applied: false as const, alreadyDecided: false };
    }
    if (existing.therapyProposal?.id !== args.proposalId) {
      const alreadyDecided = existing.therapyDecision?.proposalId === args.proposalId;
      return { applied: false as const, alreadyDecided };
    }

    const decision = {
      proposalId: args.proposalId,
      status: args.status,
      decidedAt: new Date().toISOString(),
    };
    await ctx.db.patch(existing._id, {
      therapyProposal: undefined,
      therapyDecision: decision,
    });

    // Notify every actively linked doctor: the caregiver's decision is the event doctors care
    // about most, so it lands in their alert feed (and email, when configured) immediately.
    const links = await ctx.db
      .query("doctorPatientLinks")
      .withIndex("by_accessCode", (q) => q.eq("accessCode", args.accessCode))
      .collect();
    const patientName = existing.profile?.childName ?? args.accessCode;
    const now = Date.now();
    for (const link of links) {
      if (link.revokedAt != null) continue;
      await ctx.db.insert("doctorAlerts", {
        doctorId: link.doctorId,
        accessCode: args.accessCode,
        kind: args.status === "approved" ? "decision_approved" : "decision_declined",
        message: `${patientName}'s caregiver ${args.status} your treatment change`,
        proposalId: args.proposalId,
        createdAt: now,
      });
    }

    return { applied: true as const, decision };
  },
});

/**
 * Record a lab-measured A1C for a patient (doctor-entered in the portal). Overwrites the previous
 * lab value — the portal shows the latest lab result against the CGM-estimated GMI. Also writes a
 * compliance access-log entry attributing the change to the doctor.
 */
export const setLabA1c = mutation({
  args: {
    serverSecret: v.string(),
    accessCode: v.string(),
    labA1c: labA1c,
  },
  handler: async (ctx, args) => {
    requireIngestSecret(args.serverSecret);
    const existing = await ctx.db
      .query("doctorPortalState")
      .withIndex("by_accessCode", (q) => q.eq("accessCode", args.accessCode))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { labA1c: args.labA1c });
    } else {
      await ctx.db.insert("doctorPortalState", {
        accessCode: args.accessCode,
        messages: [],
        labA1c: args.labA1c,
      });
    }
    await ctx.db.insert("doctorAccessLogs", {
      doctorId: args.labA1c.enteredByDoctorId as Id<"doctorAccounts">,
      accessCode: args.accessCode,
      action: "recorded_lab_a1c",
      createdAt: Date.now(),
    });
    return args.labA1c;
  },
});

/** Idempotent demo seed (matches legacy in-memory DEMO patient). */
export const seedDemo = mutation({
  args: { serverSecret: v.string() },
  handler: async (ctx, args) => {
    requireIngestSecret(args.serverSecret);
    const existing = await ctx.db
      .query("doctorPortalState")
      .withIndex("by_accessCode", (q) => q.eq("accessCode", DEMO_CODE))
      .unique();
    if (existing) {
      return { seeded: false as const };
    }

    const demoReadings = generateDemoReadings();
    const demoMessages = [
      {
        id: "msg-1",
        timestamp: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
        text: "Hi Dr. Chen! Emma had a rough night, lots of lows around 2–4 AM. We adjusted her basal but want your input.",
        sender: "guardian" as const,
        read: true,
      },
      {
        id: "msg-2",
        timestamp: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000 + 30 * 60 * 1000).toISOString(),
        text: "Thanks for the heads up. Looking at her CGM data now. Those nocturnal lows are likely from the dinner bolus stacking. Let's reduce her dinner I:C ratio from 1:10 to 1:12 and watch for a few days.",
        sender: "doctor" as const,
        read: true,
      },
      {
        id: "msg-3",
        timestamp: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        text: "The adjustment seems to be working! Only one mild low last night at 68, came back up on her own. Should we keep this ratio?",
        sender: "guardian" as const,
        read: false,
      },
    ];

    await ctx.db.insert("doctorPortalState", {
      accessCode: DEMO_CODE,
      messages: demoMessages,
      profile: {
        childName: "Emma Chen",
        parentName: "Sarah Chen",
        diabetesType: "Type 1",
        dateOfBirth: "2014-06-15",
        weightLbs: 68,
        doctorName: "Dr. Michael Chen",
        insulinTypes: ["Humalog", "Lantus"],
        carbRatio: 10,
        targetGlucose: 110,
        correctionFactor: 50,
      },
      glucoseReadings: demoReadings,
      insulinLog: [
        {
          id: "ins-1",
          timestamp: new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString(),
          units: 3.5,
          type: "bolus",
          note: "Lunch - pasta",
          foodLogId: "food-1",
        },
        {
          id: "ins-2",
          timestamp: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
          units: 1.0,
          type: "correction",
          note: "BG was 185",
        },
        {
          id: "ins-3",
          timestamp: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
          units: 2.5,
          type: "bolus",
          note: "Snack",
          foodLogId: "food-2",
        },
        {
          id: "ins-4",
          timestamp: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
          units: 4.0,
          type: "bolus",
          note: "Dinner - pizza",
        },
        {
          id: "ins-5",
          timestamp: new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString(),
          units: 12,
          type: "manual",
          note: "Lantus nightly dose",
        },
      ],
      foodLog: [
        {
          id: "food-1",
          timestamp: new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString(),
          foodName: "Pasta with marinara sauce",
          estimatedCarbs: 52,
          insulinUnits: 3.5,
          confidence: "high",
          fromPhoto: true,
        },
        {
          id: "food-2",
          timestamp: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
          foodName: "Apple with peanut butter",
          estimatedCarbs: 28,
          insulinUnits: 2.5,
          confidence: "medium",
          fromPhoto: false,
        },
        {
          id: "food-3",
          timestamp: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
          foodName: "Cheese pizza (2 slices)",
          estimatedCarbs: 60,
          insulinUnits: 4.0,
          confidence: "medium",
          fromPhoto: true,
        },
      ],
      alertPreferences: {
        lowThreshold: 70,
        highThreshold: 180,
        urgentLowThreshold: 55,
        urgentHighThreshold: 250,
      },
      syncedAt: new Date().toISOString(),
    });

    return { seeded: true as const };
  },
});
