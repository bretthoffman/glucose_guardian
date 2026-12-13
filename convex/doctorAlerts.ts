import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { alertEmailsEnabled, sendEmail } from "./email";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
} from "./_generated/server";
import { constantTimeEqual } from "./secretCompare";

/**
 * Doctor alert engine: a 5-minute cron scans every linked patient for urgent lows/highs and
 * stale data (with per-kind cooldowns so doctors aren't spammed), and `doctor.decideOrder`
 * appends caregiver-decision alerts as they happen. The portal polls `list` for its bell badge;
 * when DOCTOR_ALERT_EMAILS=on (and RESEND_API_KEY is set), new alerts are also emailed to the
 * doctor, and a Monday cron sends a per-doctor weekly patient digest. Without that switch,
 * everything except email still works — alerts land in the portal.
 */

function requireDoctorApiSecret(provided: string) {
  const expected = process.env.CONVEX_DOCTOR_API_SECRET;
  if (!expected || !constantTimeEqual(provided, expected)) {
    throw new Error("Unauthorized doctor API");
  }
}

const STALE_AFTER_MS = 12 * 60 * 60 * 1000;
const URGENT_COOLDOWN_MS = 2 * 60 * 60 * 1000;
const STALE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

// ── Portal-facing ────────────────────────────────────────────────────────────

export const list = query({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const rows = await ctx.db
      .query("doctorAlerts")
      .withIndex("by_doctorId", (q) => q.eq("doctorId", args.doctorId))
      .order("desc")
      .take(30);
    return {
      unreadCount: rows.filter((r) => !r.readAt).length,
      alerts: rows.map((r) => ({
        id: r._id,
        kind: r.kind,
        accessCode: r.accessCode,
        message: r.message,
        value: r.value,
        createdAt: r.createdAt,
        readAt: r.readAt,
      })),
    };
  },
});

export const markAllRead = mutation({
  args: {
    serverSecret: v.string(),
    doctorId: v.id("doctorAccounts"),
  },
  handler: async (ctx, args) => {
    requireDoctorApiSecret(args.serverSecret);
    const rows = await ctx.db
      .query("doctorAlerts")
      .withIndex("by_doctorId", (q) => q.eq("doctorId", args.doctorId))
      .order("desc")
      .take(200);
    const now = Date.now();
    for (const r of rows) {
      if (!r.readAt) await ctx.db.patch(r._id, { readAt: now });
    }
    return { ok: true as const };
  },
});

// ── Scan (cron every 5 minutes) ──────────────────────────────────────────────

type AlertKind = Doc<"doctorAlerts">["kind"];

/**
 * ONE page of the alert scan. Paginating by `doctorPatientLinks` keeps every transaction bounded
 * (each `doctorPortalState` row carries a full readings snapshot, so a whole-table scan stops
 * fitting in one mutation at a few dozen patients — and then NOBODY gets alerts). Links sharing a
 * code are grouped within the page; the per-link cooldown read keeps a code whose links straddle a
 * page boundary from double-alerting. A bad patient row is caught and skipped, never fatal.
 */
export const scanPage = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), pageSize: v.number() },
  handler: async (
    ctx,
    args,
  ): Promise<{ created: Id<"doctorAlerts">[]; continueCursor: string; isDone: boolean }> => {
    const page = await ctx.db
      .query("doctorPatientLinks")
      .paginate({ cursor: args.cursor, numItems: args.pageSize });
    const links = page.page.filter((l) => l.revokedAt == null);
    const byCode = new Map<string, typeof links>();
    for (const l of links) {
      const arr = byCode.get(l.accessCode) ?? [];
      arr.push(l);
      byCode.set(l.accessCode, arr);
    }

    const created: Id<"doctorAlerts">[] = [];
    const now = Date.now();

    for (const [code, codeLinks] of byCode) {
      try {
        await scanCode(ctx, code, codeLinks, now, created);
      } catch (err) {
        // Row-level isolation: one malformed patient must not cost every other patient their alerts.
        console.warn(`[doctorAlerts] scan skipped code (bad row): ${String(err)}`);
      }
    }
    return { created, continueCursor: page.continueCursor, isDone: page.isDone };
  },
});

async function scanCode(
  ctx: MutationCtx,
  code: string,
  codeLinks: Doc<"doctorPatientLinks">[],
  now: number,
  created: Id<"doctorAlerts">[],
) {
  const state = await ctx.db
    .query("doctorPortalState")
    .withIndex("by_accessCode", (q) => q.eq("accessCode", code))
    .unique();
  const name = state?.profile?.childName ?? code;

  // Freshest known reading: durable ingestion store first, phone snapshot as fallback.
  let userId = codeLinks.find((l) => l.patientUserId)?.patientUserId ?? null;
  if (!userId) {
    const profile = await ctx.db
      .query("patientProfiles")
      .withIndex("by_doctorCode", (q) => q.eq("doctorCode", code))
      .first();
    userId = profile?.userId ?? null;
  }
  let latestValue: number | null = null;
  let latestMs: number | null = null;
  if (userId) {
    const row = await ctx.db
      .query("patientGlucoseReadings")
      .withIndex("by_user_time", (q) => q.eq("userId", userId))
      .order("desc")
      .first();
    if (row) {
      latestValue = row.glucose;
      latestMs = Date.parse(row.timestamp);
    }
  }
  const snap = state?.glucoseReadings;
  if (snap?.length) {
    const last = snap[snap.length - 1];
    const t = Date.parse(last.timestamp);
    if (latestMs == null || t > latestMs) {
      latestMs = t;
      latestValue = last.value;
    }
  }
  if (latestMs == null || Number.isNaN(latestMs)) return;

  const prefs = state?.alertPreferences;
  const urgentLow = prefs?.urgentLowThreshold ?? 55;
  const urgentHigh = prefs?.urgentHighThreshold ?? 250;

  let kind: AlertKind | null = null;
  let message = "";
  let value: number | undefined;
  if (now - latestMs > STALE_AFTER_MS) {
    kind = "stale_data";
    message = `${name}: no CGM data for ${Math.round((now - latestMs) / 3_600_000)} hours`;
  } else if (latestValue != null && latestValue <= urgentLow) {
    kind = "urgent_low";
    value = latestValue;
    message = `${name}: URGENT LOW at ${latestValue} mg/dL`;
  } else if (latestValue != null && latestValue >= urgentHigh) {
    kind = "urgent_high";
    value = latestValue;
    message = `${name}: urgent high at ${latestValue} mg/dL`;
  }
  if (!kind) return;

  const cooldown = kind === "stale_data" ? STALE_COOLDOWN_MS : URGENT_COOLDOWN_MS;
  for (const link of codeLinks) {
    const last = await ctx.db
      .query("doctorAlerts")
      .withIndex("by_doctor_code_kind", (q) =>
        q.eq("doctorId", link.doctorId).eq("accessCode", code).eq("kind", kind),
      )
      .order("desc")
      .first();
    if (last && now - last.createdAt < cooldown) continue;
    created.push(
      await ctx.db.insert("doctorAlerts", {
        doctorId: link.doctorId,
        accessCode: code,
        kind,
        message,
        value,
        createdAt: now,
      }),
    );
  }
}

// ── Email delivery (Resend; sends only while DOCTOR_ALERT_EMAILS=on — see email.ts) ──

export const getForEmail = internalQuery({
  args: { ids: v.array(v.id("doctorAlerts")) },
  handler: async (ctx, args) => {
    const out: { id: Id<"doctorAlerts">; email: string; message: string; kind: string }[] = [];
    for (const id of args.ids) {
      const alert = await ctx.db.get(id);
      if (!alert || alert.emailedAt) continue;
      const doctor = await ctx.db.get(alert.doctorId);
      if (!doctor?.email) continue;
      out.push({ id, email: doctor.email, message: alert.message, kind: alert.kind });
    }
    return out;
  },
});

export const markEmailed = internalMutation({
  args: { ids: v.array(v.id("doctorAlerts")) },
  handler: async (ctx, args) => {
    const now = Date.now();
    for (const id of args.ids) {
      await ctx.db.patch(id, { emailedAt: now });
    }
  },
});

/**
 * Cron entrypoint: scan for new alert conditions page by page, then email whatever was created.
 * A failed page ends the cycle early (row failures are already isolated inside `scanPage`) but
 * still emails what was created — and the next 5-minute cycle starts over from the top.
 */
export const scanAndNotify = internalAction({
  args: {},
  handler: async (ctx) => {
    const created: Id<"doctorAlerts">[] = [];
    let cursor: string | null = null;
    // Page size 8 keeps each transaction small even with fat portal-state snapshots; the page cap
    // (64 → 512 links a cycle, far past current scale) only exists so a pagination bug can never
    // spin the cron forever.
    for (let pages = 0; pages < 64; pages++) {
      try {
        const res: { created: Id<"doctorAlerts">[]; continueCursor: string; isDone: boolean } =
          await ctx.runMutation(internal.doctorAlerts.scanPage, { cursor, pageSize: 8 });
        created.push(...res.created);
        if (res.isDone) break;
        cursor = res.continueCursor;
      } catch (err) {
        console.warn(`[doctorAlerts] scan page failed; cycle ends early: ${String(err)}`);
        break;
      }
    }
    if (!created.length || !alertEmailsEnabled()) return;

    const rows = await ctx.runQuery(internal.doctorAlerts.getForEmail, { ids: created });
    const byEmail = new Map<string, typeof rows>();
    for (const r of rows) {
      const arr = byEmail.get(r.email) ?? [];
      arr.push(r);
      byEmail.set(r.email, arr);
    }
    const sent: Id<"doctorAlerts">[] = [];
    for (const [email, alerts] of byEmail) {
      const urgent = alerts.some((a) => a.kind === "urgent_low" || a.kind === "urgent_high");
      const subject = `${urgent ? "⚠ " : ""}Glucose Guardian: ${alerts.length} patient alert${alerts.length === 1 ? "" : "s"}`;
      const html = `<p>New alerts from your Glucose Guardian portal:</p><ul>${alerts
        .map((a) => `<li>${a.message}</li>`)
        .join("")}</ul><p style="color:#666;font-size:12px">Open the doctor portal to review. You receive these because alert emails are enabled for your account's deployment.</p>`;
      if (await sendEmail(email, subject, html)) {
        sent.push(...alerts.map((a) => a.id));
      }
    }
    if (sent.length) await ctx.runMutation(internal.doctorAlerts.markEmailed, { ids: sent });
  },
});

// ── Weekly digest (Mondays; sends only while DOCTOR_ALERT_EMAILS=on) ─────────

/**
 * The digest is read in THREE bounded steps (doctors → one doctor's links → one patient's week)
 * so no single transaction ever scales with doctor count × patient count × readings. One patient's
 * week is ~2.1k rows; a whole-practice read in one query would cross Convex's scan limits at under
 * ten patients and the digest would simply stop sending.
 */
export const digestDoctors = internalQuery({
  args: {},
  handler: async (ctx) => {
    const doctors = await ctx.db.query("doctorAccounts").take(500);
    return doctors.map((d) => ({ doctorId: d._id, email: d.email, displayName: d.displayName }));
  },
});

export const digestLinksForDoctor = internalQuery({
  args: { doctorId: v.id("doctorAccounts") },
  handler: async (ctx, args) => {
    const links = await ctx.db
      .query("doctorPatientLinks")
      .withIndex("by_doctorId", (q) => q.eq("doctorId", args.doctorId))
      .take(500);
    return links
      .filter((l) => l.revokedAt == null)
      .map((l) => ({
        accessCode: l.accessCode,
        displayName: l.displayName ?? null,
        patientUserId: l.patientUserId ?? null,
      }));
  },
});

type DigestPatient = {
  name: string;
  code: string;
  avg: number | null;
  tir: number | null;
  latest: string;
  changes: number;
  pending: boolean;
};

export const digestForPatient = internalQuery({
  args: {
    accessCode: v.string(),
    displayName: v.union(v.string(), v.null()),
    patientUserId: v.union(v.id("users"), v.null()),
  },
  handler: async (ctx, args): Promise<DigestPatient> => {
    const weekAgoIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const state = await ctx.db
      .query("doctorPortalState")
      .withIndex("by_accessCode", (q) => q.eq("accessCode", args.accessCode))
      .unique();
    const name = state?.profile?.childName ?? args.displayName ?? args.accessCode;

    let readings: { value: number; timestamp: string }[] = [];
    if (args.patientUserId) {
      const rows = await ctx.db
        .query("patientGlucoseReadings")
        .withIndex("by_user_time", (q) =>
          q.eq("userId", args.patientUserId!).gte("timestamp", weekAgoIso),
        )
        .take(2100);
      readings = rows.map((r) => ({ value: r.glucose, timestamp: r.timestamp }));
    }
    if (!readings.length && state?.glucoseReadings?.length) {
      readings = state.glucoseReadings.filter((r) => r.timestamp >= weekAgoIso);
    }

    const low = state?.alertPreferences?.lowThreshold ?? 70;
    const high = state?.alertPreferences?.highThreshold ?? 180;
    const n = readings.length;
    const avg = n ? Math.round(readings.reduce((a, r) => a + r.value, 0) / n) : null;
    const tir = n
      ? Math.round((readings.filter((r) => r.value >= low && r.value <= high).length / n) * 100)
      : null;
    const newest = n ? readings[n - 1] : undefined;
    const latest = newest
      ? `${newest.value} mg/dL (${Math.round((Date.now() - Date.parse(newest.timestamp)) / 3_600_000)}h ago)`
      : "no data";
    const changes = (state?.settingsHistory ?? []).filter((c) => c.changedAt >= weekAgoIso).length;

    return {
      name,
      code: args.accessCode,
      avg,
      tir,
      latest,
      changes,
      pending: !!state?.therapyProposal,
    };
  },
});

export const weeklyDigest = internalAction({
  args: {},
  handler: async (ctx) => {
    if (!alertEmailsEnabled()) return;
    const doctors = await ctx.runQuery(internal.doctorAlerts.digestDoctors, {});
    for (const d of doctors) {
      let patients: DigestPatient[];
      try {
        const links = await ctx.runQuery(internal.doctorAlerts.digestLinksForDoctor, {
          doctorId: d.doctorId,
        });
        patients = [];
        for (const link of links) {
          try {
            patients.push(await ctx.runQuery(internal.doctorAlerts.digestForPatient, link));
          } catch (err) {
            // One bad patient must not cost the doctor (or any other doctor) the whole digest.
            console.warn(`[doctorAlerts] digest skipped a patient: ${String(err)}`);
          }
        }
      } catch (err) {
        console.warn(`[doctorAlerts] digest failed for a doctor: ${String(err)}`);
        continue;
      }
      if (!patients.length) continue;
      const rows = patients
        .map(
          (p) =>
            `<tr><td>${p.name}</td><td>${p.avg != null ? `${p.avg} mg/dL` : "—"}</td><td>${p.tir != null ? `${p.tir}%` : "—"}</td><td>${p.latest}</td><td>${p.changes || "—"}</td><td>${p.pending ? "Yes" : "—"}</td></tr>`,
        )
        .join("");
      const html = `<p>Hi ${d.displayName},</p><p>Your weekly patient summary:</p>
<table border="0" cellpadding="6" style="border-collapse:collapse;font-size:13px">
<tr style="color:#666;text-align:left"><th>Patient</th><th>Avg (7d)</th><th>Time in range</th><th>Latest reading</th><th>Setting changes</th><th>Pending proposal</th></tr>
${rows}</table>
<p style="color:#666;font-size:12px">Open the doctor portal for full trends and comparisons.</p>`;
      await sendEmail(d.email, "Your weekly Glucose Guardian patient summary", html);
    }
  },
});
