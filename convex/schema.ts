import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Optional per-meal-window dose-setting overrides (breakfast/lunch/dinner/night). The base
 * carbRatio/correctionFactor stay the user's source of truth; an override wins only for its
 * window. Shared with co-guardians/caregivers exactly like the base values.
 */
const doseSettingsOverride = v.object({
  carbRatio: v.optional(v.number()),
  correctionFactor: v.optional(v.number()),
});
export const doseSettingsByTime = v.object({
  breakfast: v.optional(doseSettingsOverride),
  lunch: v.optional(doseSettingsOverride),
  dinner: v.optional(doseSettingsOverride),
  night: v.optional(doseSettingsOverride),
});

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
  /** Caregiver phone, when the app captures + syncs it (surfaced in the portal patient header). */
  caregiverPhone: v.optional(v.string()),
  diabetesType: v.string(),
  dateOfBirth: v.string(),
  weightLbs: v.optional(v.number()),
  doctorName: v.optional(v.string()),
  insulinTypes: v.optional(v.array(v.string())),
  /** Of insulinTypes: the ones taken as a pen / as a vial (missing = from before pen/vial). */
  insulinPens: v.optional(v.array(v.string())),
  insulinVials: v.optional(v.array(v.string())),
  /** Meal tips: shown to caregivers / nurses, and in Child Mode (guardians always see them). */
  mealTipsCaregivers: v.optional(v.boolean()),
  mealTipsChildMode: v.optional(v.boolean()),
  carbRatio: v.optional(v.number()),
  targetGlucose: v.optional(v.number()),
  correctionFactor: v.optional(v.number()),
  /** Small (~192px JPEG) base64 data-URI of the patient's photo, synced from the app. */
  photoDataUri: v.optional(v.string()),
  /** Per-meal-window overrides the patient actually doses on (the app sends these with each sync). */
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
  /** Owner's Emergency Text Alerts toggle — kid/caregiver sessions mirror it LOCKED. */
  emergencyAlertsEnabled: v.optional(v.boolean()),
  /** One-tap SMS banner (build-the-text-for-you). Default OFF; main accounts only. */
  oneTapTextEnabled: v.optional(v.boolean()),
  /** ADULT main accounts: delay urgent-glucose pushes to caregiver ACCESS-CODE devices by
   *  `waitWindowMinutes` (1–15), giving the adult a confirm-you're-OK window first. */
  waitWindowEnabled: v.optional(v.boolean()),
  waitWindowMinutes: v.optional(v.number()),
});

/**
 * A doctor-proposed treatment-setting change awaiting caregiver confirmation. At most one is
 * pending per access code (`doctorPortalState.therapyProposal`). Built server-side (api-server)
 * from the doctor's authenticated identity — never trusted from the mobile app.
 */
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

/** The caregiver's decision on the most recent proposal (surfaced back to the doctor portal). */
const therapyDecision = v.object({
  proposalId: v.string(),
  status: v.union(v.literal("approved"), v.literal("declined")),
  decidedAt: v.string(),
});

/**
 * One entry in the treatment-settings change history. Auto-captured on sync whenever the patient's
 * carb ratio / correction factor / target glucose differs from the previous entry — so the portal
 * can show when each value changed and compare glucose trends before vs after.
 */
const settingsChange = v.object({
  changedAt: v.string(),
  carbRatio: v.optional(v.number()),
  correctionFactor: v.optional(v.number()),
  targetGlucose: v.optional(v.number()),
});

/** A lab-measured A1C the doctor recorded in the portal (compared against the estimated GMI). */
const labA1c = v.object({
  value: v.number(),
  measuredAt: v.string(),
  enteredByDoctorId: v.string(),
  enteredByName: v.string(),
  enteredAt: v.string(),
});

/**
 * Patient app accounts. Identity is moving to Clerk (Google + email/password): `clerkId` is the Clerk
 * `subject` and becomes the real credential, replacing the legacy client-supplied `passwordHash`.
 *
 * Both fields are optional during the migration — new Clerk accounts have no `passwordHash`, and rows
 * created before the cutover have no `clerkId`. `passwordHash` is deleted once every function has
 * moved to `requireUser` (see PREBUILD_PLAN_01 §3). NOTE: `doctorAccounts.passwordHash` is a SEPARATE
 * auth system for the doctor portal and is deliberately NOT part of this migration.
 */
const users = defineTable({
  email: v.string(),
  passwordHash: v.optional(v.string()),
  clerkId: v.optional(v.string()),
  createdAt: v.number(),
  updatedAt: v.number(),
  /** Last successful legacy {userId, passwordHash} mutation auth — telemetry for the legacy-path sunset. */
  lastLegacyAuthAt: v.optional(v.number()),
})
  .index("by_email", ["email"])
  .index("by_clerkId", ["clerkId"]);

/**
 * Shared failed-attempt throttle for code-keyed public surfaces (doctor bridge, portal passes).
 * Keys look like `bridgeCode:<caller>` (policies in throttle.ts). Same shape as doctorAuthThrottle,
 * which stays separate because doctorAuth owns its own policies and cleanup.
 */
const rateLimits = defineTable({
  key: v.string(),
  failures: v.number(),
  windowStart: v.number(),
  lockedUntil: v.optional(v.number()),
}).index("by_key", ["key"]);

const patientAccessLogEntry = v.object({
  id: v.string(),
  timestamp: v.string(),
  action: v.string(),
  actor: v.union(v.literal("owner"), v.literal("caregiver"), v.literal("doctor")),
});

/** One profile row per Convex-backed patient user (mobile `UserProfile`). */
const patientProfiles = defineTable({
  userId: v.id("users"),
  childName: v.string(),
  /** Optional last name for the child/adult/nurse (first name stays in `childName`). */
  childLastName: v.optional(v.string()),
  parentName: v.optional(v.string()),
  /** Optional last name for the guardian (first name stays in `parentName`). */
  parentLastName: v.optional(v.string()),
  accountRole: v.optional(v.union(v.literal("parent"), v.literal("adult"), v.literal("caregiver"))),
  /** Caregiver (school nurse) accounts: the org they're with, e.g. a school name. Optional. */
  organization: v.optional(v.string()),
  diabetesType: v.union(v.literal("type1"), v.literal("type2"), v.literal("other")),
  dateOfBirth: v.string(),
  weightLbs: v.optional(v.number()),
  doctorName: v.optional(v.string()),
  doctorEmail: v.optional(v.string()),
  doctorPhone: v.optional(v.string()),
  doctorInstitution: v.optional(v.string()),
  insulinTypes: v.optional(v.array(v.string())),
  /** Of insulinTypes: the ones taken as a pen / as a vial (missing = from before pen/vial). */
  insulinPens: v.optional(v.array(v.string())),
  insulinVials: v.optional(v.array(v.string())),
  /** Meal tips: shown to caregivers / nurses, and in Child Mode (guardians always see them). */
  mealTipsCaregivers: v.optional(v.boolean()),
  mealTipsChildMode: v.optional(v.boolean()),
  profilePhotoUri: v.optional(v.string()),
  /**
   * The child's photo for the whole care circle: a small JPEG data URI (convex/profilePhoto.ts).
   * Server-only field: never part of the profile save payload, carried forward by `replace`.
   */
  sharedPhoto: v.optional(v.string()),
  sharedPhotoUpdatedAt: v.optional(v.number()),
  childModeEnabled: v.optional(v.boolean()),
  caregiverCode: v.optional(v.string()),
  caregiverCodeIssuedAt: v.optional(v.string()),
  doctorCode: v.optional(v.string()),
  doctorCodeIssuedAt: v.optional(v.string()),
  accessLog: v.optional(v.array(patientAccessLogEntry)),
  carbRatio: v.optional(v.number()),
  targetGlucose: v.optional(v.number()),
  correctionFactor: v.optional(v.number()),
  doseSettingsByTime: v.optional(doseSettingsByTime),
  /** When / through what the dose settings last changed (see patientProfile.setDoseSettings). */
  doseSettingsUpdatedAt: v.optional(v.number()),
  doseSettingsUpdatedBy: v.optional(v.string()),
  // Glucose alert thresholds, account-scoped so an access-code (kid/caregiver) device shows the
  // code owner's ranges — not whatever was cached locally from a previous sign-in.
  alertPreferences: v.optional(alertPreferences),
  updatedAt: v.number(),
})
  .index("by_userId", ["userId"])
  .index("by_caregiverCode", ["caregiverCode"])
  .index("by_doctorCode", ["doctorCode"]);

const doseAuditValues = v.object({
  carbRatio: v.optional(v.number()),
  targetGlucose: v.optional(v.number()),
  correctionFactor: v.optional(v.number()),
  hasTimeOverrides: v.optional(v.boolean()),
});

/**
 * Append-only record of every dose-settings change — and of every ATTEMPT to change them through a
 * generic profile save, which the server now ignores. Dose math silently changing was the hardest
 * class of bug this app has had precisely because nothing recorded who wrote what; this does.
 *  - kind "changed": the values were updated (setDoseSettings, or the first fill of an empty row).
 *  - kind "ignored": a profile save carried different dose values and they were NOT applied.
 */
const doseSettingsAudit = defineTable({
  patientUserId: v.id("users"),
  actorUserId: v.optional(v.id("users")),
  kind: v.union(v.literal("changed"), v.literal("ignored")),
  /** Where it came from: "dashboard", "treatment-proposal", "onboarding", "profile-save", … */
  source: v.string(),
  before: doseAuditValues,
  after: doseAuditValues,
  appVersion: v.optional(v.string()),
  at: v.number(),
}).index("by_patient", ["patientUserId", "at"]);

/**
 * Guardian Mode PIN verifier — one row per authenticated patient account (`users`).
 * Hash/salt are server-only; client queries return safe status via `patientGuardianPin.getStatus`.
 */
const patientGuardianPins = defineTable({
  userId: v.id("users"),
  pinHash: v.string(),
  pinSalt: v.string(),
  hashVersion: v.number(),
  state: v.union(v.literal("active")),
  failedAttempts: v.number(),
  lastFailedAt: v.optional(v.number()),
  lockoutUntil: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
  /** Sanitized marker when row was created via legacy missing-PIN recovery. */
  migrationMarker: v.optional(v.string()),
}).index("by_userId", ["userId"]);

/** Doctor portal accounts (separate from patient `users`). */
const doctorAccounts = defineTable({
  email: v.string(),
  /**
   * Pre-scrypt stored password value — reversible, so it's replaced by `passwordDigest` at the
   * doctor's next sign-in (and by doctorAuthActions.migrateLegacyPasswords for everyone else).
   */
  passwordHash: v.optional(v.string()),
  /** scrypt digest of the password (doctorAuth/passwordNode.ts): `scrypt$N$r$p$salt$hash`. */
  passwordDigest: v.optional(v.string()),
  passwordUpdatedAt: v.optional(v.number()),
  /** Full name for portal display, e.g. "Dr. Alex Rivera" (composed from the parts below). */
  displayName: v.string(),
  /** Structured name. `title` + `lastName` form the patient-facing byline on treatment proposals. */
  title: v.optional(v.string()),
  firstName: v.optional(v.string()),
  lastName: v.optional(v.string()),
  /** Clinical specialty / position shown in the portal (e.g. "Pediatric Endocrinology"). */
  specialty: v.optional(v.string()),
  /** Small (~256px JPEG) base64 data-URI avatar the doctor uploads in the portal. */
  photoDataUri: v.optional(v.string()),
  institution: v.optional(v.string()),
  /**
   * Account-level portal quick-unlock PIN (client-hashed; server stores/compares the hash only).
   * Lives on the account — not the device — so a doctor who signs in from any clinic computer
   * uses the same PIN instead of re-creating one per machine. The real auth boundary remains the
   * Bearer session; the PIN only re-gates an already-authenticated session after idle.
   */
  pinHash: v.optional(v.string()),
  /** scrypt digest of the PIN (same format as passwordDigest); replaces the browser-computed
   *  32-bit `pinHash` — set on new PINs and upgraded in place on first successful verify. */
  pinDigest: v.optional(v.string()),
  pinUpdatedAt: v.optional(v.number()),
  /** The organization whose license key the account was created with (none for invite sign-ups). */
  organizationId: v.optional(v.id("doctorOrganizations")),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_email", ["email"])
  .index("by_organizationId", ["organizationId"]);

/**
 * A licensed organization (clinic, hospital, practice). Its staff sign up with the organization's
 * license key instead of one invite each; the key fills in the organization, and `seats` and
 * `allowedDomains` bound who can join. Managed with the admin functions in doctorAuthActions.ts.
 */
const doctorOrganizations = defineTable({
  name: v.string(),
  /** Shown under the name when a doctor enters the key, e.g. "Charlotte, NC". */
  location: v.optional(v.string()),
  /** How many doctor accounts may join with the license key. */
  seats: v.number(),
  /** Work-email domains allowed to join (e.g. ["riverside.org"]; subdomains count). Empty = any. */
  allowedDomains: v.array(v.string()),
  note: v.optional(v.string()),
  createdAt: v.number(),
  updatedAt: v.number(),
}).index("by_name", ["name"]);

/**
 * License keys, stored only as a SHA-256 hash (the key is shown once, when it's created). An
 * organization has at most one live key; issuing a new one revokes the old.
 */
const doctorLicenseKeys = defineTable({
  organizationId: v.id("doctorOrganizations"),
  keyHash: v.string(),
  createdAt: v.number(),
  revokedAt: v.optional(v.number()),
})
  .index("by_keyHash", ["keyHash"])
  .index("by_organizationId", ["organizationId"]);

/**
 * One-time email verification codes for license-key sign-up (a shared key doesn't prove which
 * email the person owns; this does). Hashed, short-lived, and limited to a few guesses.
 */
const doctorEmailCodes = defineTable({
  email: v.string(),
  codeHash: v.string(),
  createdAt: v.number(),
  expiresAt: v.number(),
  attempts: v.number(),
  usedAt: v.optional(v.number()),
}).index("by_email", ["email"]);

/**
 * Doctor sign-up is by invitation only. An admin creates an invite for one email
 * (doctorAuthActions.createInvite); the code is shown once and stored here only as a SHA-256
 * hash. Single use, expires after DOCTOR_AUTH_CONFIG.INVITE_VALID_MS.
 */
const doctorInvites = defineTable({
  codeHash: v.string(),
  email: v.string(),
  note: v.optional(v.string()),
  createdAt: v.number(),
  expiresAt: v.number(),
  usedAt: v.optional(v.number()),
  usedByDoctorId: v.optional(v.id("doctorAccounts")),
  revokedAt: v.optional(v.number()),
})
  .index("by_codeHash", ["codeHash"])
  .index("by_email", ["email"]);

/**
 * Failed-attempt counters for doctor sign-in, invite redemption and patient linking, keyed like
 * `login:email:<email>` or `link:ip:<ip>` (policies in doctorAuth/config.ts).
 */
const doctorAuthThrottle = defineTable({
  key: v.string(),
  failures: v.number(),
  windowStart: v.number(),
  lockedUntil: v.optional(v.number()),
}).index("by_key", ["key"]);

/** Bearer session tokens for doctor API auth (token stored as SHA-256 hash). */
const doctorSessions = defineTable({
  doctorId: v.id("doctorAccounts"),
  tokenHash: v.string(),
  expiresAt: v.number(),
  createdAt: v.number(),
})
  .index("by_tokenHash", ["tokenHash"])
  .index("by_doctorId", ["doctorId"]);

/**
 * Doctor-facing alerts (urgent low/high, stale data, caregiver decisions). Rows are created by
 * the 5-minute scan cron in `doctorAlerts.ts` (with per-kind cooldowns) and by `doctor.decideOrder`
 * when a caregiver acts on a proposal. Read/badged by the portal; optionally emailed via Resend.
 */
const doctorAlerts = defineTable({
  doctorId: v.id("doctorAccounts"),
  accessCode: v.string(),
  kind: v.union(
    v.literal("urgent_low"),
    v.literal("urgent_high"),
    v.literal("stale_data"),
    v.literal("decision_approved"),
    v.literal("decision_declined"),
    /** A school nurse replied in their Care Circle chat with the doctor. */
    v.literal("nurse_message"),
  ),
  message: v.string(),
  value: v.optional(v.number()),
  proposalId: v.optional(v.string()),
  createdAt: v.number(),
  readAt: v.optional(v.number()),
  emailedAt: v.optional(v.number()),
})
  .index("by_doctorId", ["doctorId"])
  .index("by_doctor_code_kind", ["doctorId", "accessCode", "kind"]);

/**
 * Compliance access log: who (doctor) did what on which patient, when. "viewed" entries are
 * deduped to one per 30 minutes per doctor+patient (the portal polls continuously).
 */
const doctorAccessLogs = defineTable({
  doctorId: v.id("doctorAccounts"),
  accessCode: v.string(),
  action: v.string(),
  createdAt: v.number(),
})
  .index("by_accessCode", ["accessCode"])
  .index("by_doctor_code_action", ["doctorId", "accessCode", "action"]);

/** Persistent association between a doctor account and a patient access code. */
export const caregiverTitle = v.union(
  v.literal("mother"),
  v.literal("father"),
  v.literal("family_member"),
  v.literal("school_nurse"),
  v.literal("organization"),
);

/**
 * The one-time Doctor Portal pass printed on a family's Visit Summary PDF. A doctor without a
 * portal account enters it to see that patient's data, view only, for 24 hours from first use.
 * One per family: once used (or turned off) no new pass is made. An unused pass is replaced after
 * 30 days. See convex/portalTrial.ts.
 */
const portalTrialPasses = defineTable({
  patientUserId: v.id("users"),
  /** Normalized code: 7 characters, no "GG-" prefix or dashes. */
  code: v.string(),
  createdAt: v.number(),
  firstUsedAt: v.optional(v.number()),
  revokedAt: v.optional(v.number()),
})
  .index("by_patient", ["patientUserId"])
  .index("by_code", ["code"]);

const doctorPatientLinks = defineTable({
  doctorId: v.id("doctorAccounts"),
  accessCode: v.string(),
  patientUserId: v.optional(v.id("users")),
  displayName: v.optional(v.string()),
  linkedAt: v.number(),
  revokedAt: v.optional(v.number()),
  /**
   * This doctor's own labels for the people who log for the patient ("Holly" → Mother), keyed by
   * the display name the portal shows on each entry. Doctor-owned and private to this link.
   */
  caregiverTitles: v.optional(
    v.array(
      v.object({
        name: v.string(),
        title: caregiverTitle,
        /** Optional specifics, e.g. the organization ("Grace Church") or "Grandmother". */
        detail: v.optional(v.string()),
        updatedAt: v.number(),
      }),
    ),
  ),
})
  .index("by_doctorId", ["doctorId"])
  .index("by_doctorId_accessCode", ["doctorId", "accessCode"])
  .index("by_accessCode", ["accessCode"]);

/** At most one CGM metadata row per Convex patient user (mobile `CGMConnection` when connected). */
const patientCgmConnections = defineTable({
  userId: v.id("users"),
  type: v.union(v.literal("dexcom"), v.literal("libre")),
  sessionId: v.optional(v.string()),
  token: v.optional(v.string()),
  outsideUS: v.optional(v.boolean()),
  libreApiBase: v.optional(v.string()),
  /** SHA-256 hex of the LibreLinkUp user id (the `Account-Id` header LibreLinkUp requires). */
  libreAccountId: v.optional(v.string()),
  connectedAt: v.optional(v.string()),
  updatedAt: v.number(),
}).index("by_userId", ["userId"]);

/**
 * Server-only Dexcom Share credentials (API + Convex secret gate).
 * Not exposed to mobile queries; used for silent session refresh.
 */
const patientDexcomCredentials = defineTable({
  userId: v.id("users"),
  dexcomUsername: v.string(),
  dexcomPassword: v.string(),
  outsideUS: v.boolean(),
  updatedAt: v.number(),
  /** Lowercased/trimmed username — lets Care Circle surface other accounts on the same sensor. */
  usernameKey: v.optional(v.string()),
})
  .index("by_userId", ["userId"])
  .index("by_usernameKey", ["usernameKey"]);

/**
 * Server-only LibreLink Up credentials (API + Convex secret gate).
 * Not exposed to mobile queries; used for silent session refresh.
 */
const patientLibreCredentials = defineTable({
  userId: v.id("users"),
  libreEmail: v.string(),
  librePassword: v.string(),
  libreApiBase: v.optional(v.string()),
  updatedAt: v.number(),
}).index("by_userId", ["userId"]);

/** Patient glucose readings (mobile `GlucoseEntry`); dedupe by `userId` + `timestamp`. */
const patientGlucoseReadings = defineTable({
  userId: v.id("users"),
  glucose: v.number(),
  timestamp: v.string(),
  anomaly: v.object({
    warning: v.boolean(),
    message: v.optional(v.string()),
  }),
  dexcomTrend: v.optional(v.union(v.number(), v.string())),
}).index("by_user_time", ["userId", "timestamp"]);

/**
 * Durable per-(user, provider) ingestion health + work-queue state for the Convex-owned CGM
 * ingestion system (`convex/cgmIngest.ts`). This is the source of truth for scheduling, leasing,
 * cursor, retry/backoff, and connection health — never console logs.
 *
 * One row per connected provider per user. Created/reset on connect (`patientCgm.replace`),
 * deleted on disconnect (`patientCgm.clear`), and lazily seeded for pre-existing connections by the
 * dispatcher. All operational fields beyond identity are optional so existing rows (and any future
 * migration) stay backward compatible.
 */
const cgmSyncState = defineTable({
  userId: v.id("users"),
  provider: v.union(v.literal("dexcom"), v.literal("libre")),

  // --- cursor / progress ---
  /** ISO timestamp of the latest successfully PERSISTED provider reading. Advances only after persistence. */
  lastReadingTimestamp: v.optional(v.string()),
  lastSuccessAt: v.optional(v.number()),
  lastAttemptAt: v.optional(v.number()),
  /** Last time a deep/reconcile fetch ran (drives interior-gap reconciliation cadence). */
  lastBackfillAt: v.optional(v.number()),

  // --- retry / health ---
  consecutiveFailures: v.number(),
  status: v.union(
    v.literal("ok"),
    v.literal("pending"),
    v.literal("retrying"),
    v.literal("needs_reconnect"), // invalid/expired credentials — user must reconnect
    v.literal("no_credentials"), // connected but no server-stored credentials to ingest with
    v.literal("connected_no_data"), // Libre: authenticated, patient found, no readings yet
    v.literal("no_shared_patient"), // Libre: authenticated, no shared connections
  ),
  /** Sanitized failure category (enum string from `cgm/core`); never raw provider/error text. */
  lastFailureCategory: v.optional(v.string()),
  lastFailureAt: v.optional(v.number()),
  /** Client-safe diagnostic category (see `convex/cgm/diagnostics.ts`). */
  providerDiagnosticCategory: v.optional(v.string()),
  /** Stable message key for mobile copy — not raw provider text. */
  providerDiagnosticMessageKey: v.optional(v.string()),
  /** Libre-only: count of shared connections on last successful provider contact. */
  libreConnectionCount: v.optional(v.number()),
  /** Whether the patient must reconnect (derived from diagnostic category). */
  reconnectRequired: v.optional(v.boolean()),
  /** Due time: the dispatcher only processes rows whose `nextEligibleAt <= now`. */
  nextEligibleAt: v.number(),
  /** True when inactivity exceeded provider retention so an interior period is unrecoverable. */
  unrecoverableGap: v.optional(v.boolean()),

  // --- lease (mutual exclusion across cron runs + expedited syncs) ---
  leaseOwner: v.optional(v.string()),
  leaseExpiresAt: v.optional(v.number()),
  /** Monotonic; bumped on every committed state update so stale workers cannot overwrite newer state. */
  generation: v.number(),

  updatedAt: v.number(),
})
  .index("by_user_provider", ["userId", "provider"])
  .index("by_due", ["nextEligibleAt"]);

/**
 * CGM ingestion health — ONE row per dispatcher shard, overwritten every cron run (never grows).
 * `utilizationPct` is active connections as a share of the theoretical ceiling
 * (shardCount × batchLimit × cadenceMinutes); the dispatcher warns in the Convex logs at ≥60%
 * so capacity gets raised before freshness degrades, not after.
 */
const cgmIngestHealth = defineTable({
  /** "<shard>/<shardCount>", e.g. "0/1". */
  shardKey: v.string(),
  updatedAt: v.number(),
  activeConnections: v.number(),
  /** Connections due at the start of this run (before the batch cap). */
  dueAtStart: v.number(),
  processed: v.number(),
  inserted: v.number(),
  failures: v.number(),
  /** How far past due the oldest due connection was when the run started (queue pressure). */
  queueLagMs: v.number(),
  /** Oldest `lastSuccessAt` gap across active connections — worst per-user staleness. */
  maxSinceSuccessMs: v.optional(v.number()),
  utilizationPct: v.number(),
  ceiling: v.number(),
}).index("by_shardKey", ["shardKey"]);

// ─── Care Circle (account roles + linking) — see CARE_CIRCLE_ROLES_AUDIT_01.md ───────────────

/** Uniform per-member grant object — same shape for links, access codes, and the patient device. */
const carePermissions = v.object({
  viewReadings: v.boolean(),
  viewLogs: v.boolean(),
  log: v.boolean(),
  useCalculator: v.boolean(),
  chat: v.boolean(),
});

/**
 * When a member may access the patient's data. Evaluated lazily at request time
 * (`convex/careSchedule.ts`) — no crons; "expired" is just what the evaluator reports.
 */
const careAccess = v.union(
  v.object({ mode: v.literal("always") }),
  v.object({ mode: v.literal("disabled") }),
  /** One-time window (grandma's visit): [startMs, endMs). */
  v.object({ mode: v.literal("window"), startMs: v.number(), endMs: v.number() }),
  /** Recurring weekly schedule (school hours). Days 0–6 (Sun–Sat) in the setter's timezone. */
  v.object({
    mode: v.literal("weekly"),
    days: v.array(v.number()),
    startMinute: v.number(),
    endMinute: v.number(),
    tzOffsetMinutes: v.number(),
  }),
);

/** Account-based care-circle membership (co-guardians: parents/spouses). Max 3 active per patient. */
const careLinks = defineTable({
  patientUserId: v.id("users"),
  memberUserId: v.id("users"),
  role: v.literal("co_guardian"),
  /** Snapshot of the member's display name for lists and log bylines. */
  displayName: v.string(),
  permissions: carePermissions,
  access: careAccess,
  status: v.union(v.literal("active"), v.literal("revoked")),
  createdAt: v.number(),
  updatedAt: v.number(),
  revokedAt: v.optional(v.number()),
  revokedBy: v.optional(v.union(v.literal("patient_side"), v.literal("member"))),
})
  .index("by_patient", ["patientUserId", "status"])
  .index("by_member", ["memberUserId", "status"])
  .index("by_patient_member", ["patientUserId", "memberUserId"]);

/** Short-lived (48h) co-guardian invite codes; redemption by a signed-in account creates the link. */
const careInvites = defineTable({
  patientUserId: v.id("users"),
  code: v.string(),
  role: v.literal("co_guardian"),
  presetPermissions: carePermissions,
  presetAccess: careAccess,
  createdByUserId: v.id("users"),
  // Directed invite: when set, this invite is "addressed" to a specific account, which sees it as an
  // incoming request it can accept in-app (no out-of-band code sharing). Untargeted invites (this
  // field absent) are the shareable-code flow — anyone with the code may redeem.
  targetUserId: v.optional(v.id("users")),
  expiresAt: v.number(),
  status: v.union(v.literal("pending"), v.literal("redeemed"), v.literal("cancelled")),
  redeemedByUserId: v.optional(v.id("users")),
  redeemedAt: v.optional(v.number()),
  createdAt: v.number(),
})
  .index("by_code", ["code"])
  .index("by_patient", ["patientUserId", "status"])
  .index("by_target", ["targetUserId", "status"]);

/**
 * Named, persistent access codes for EXTERNAL guardians (teacher / babysitter / relative) — no
 * account required; the code is the credential. Permissioned + schedule-bound, retire-able.
 * 8-char codes (legacy 6-char profile caregiverCode stays on its own separate path).
 */
const careAccessCodes = defineTable({
  patientUserId: v.id("users"),
  code: v.string(),
  /** Who/what this code is for, e.g. "Ms. Rivera (teacher)". Also the log byline if `log` is granted. */
  label: v.string(),
  /**
   * "caregiver" = external view-first access (teacher/babysitter). "child" = the patient's own kid
   * on their own phone (kids have no account) — full-ish permissions the parent controls. Absent =
   * legacy caregiver.
   */
  kind: v.optional(v.union(v.literal("caregiver"), v.literal("child"))),
  permissions: carePermissions,
  access: careAccess,
  status: v.union(v.literal("active"), v.literal("retired")),
  createdAt: v.number(),
  updatedAt: v.number(),
  retiredAt: v.optional(v.number()),
  lastUsedAt: v.optional(v.number()),
  /** Handoff: does this caregiver get the daily morning catch-up? Absent = yes. Notes picked for them always show. */
  handoffCatchUp: v.optional(v.boolean()),
})
  .index("by_code", ["code"])
  .index("by_patient", ["patientUserId", "status"]);

/**
 * Per-patient care-circle settings. Deliberately NOT on patientProfiles: the mobile app replaces
 * that document wholesale (`patientProfile.replace`), which would clobber fields it doesn't know.
 * `dependentMode` = parent-kid mode: admin control moves from the patient account to co-guardians,
 * and `devicePermissions` governs what the patient's own (kid's) device may do.
 */
const careSettings = defineTable({
  patientUserId: v.id("users"),
  dependentMode: v.boolean(),
  devicePermissions: carePermissions,
  updatedAt: v.number(),
}).index("by_patient", ["patientUserId"]);

/**
 * Per-patient shared care data beyond logs: the Quick Lookup meals list and the emergency-contact
 * pool. One row per circle (keyed by the owner/patient account); every co-guardian reads and
 * writes the same row, so an edit by one appears on all of them. Kept off `patientProfiles`
 * because the mobile app replaces that document wholesale (`patientProfile.replace`).
 */
/**
 * Persistent links from a signed-in Caregiver (school-nurse) account to the access codes it manages.
 * A nurse adds a guardian-issued access code and that child appears on their menu until the code is
 * retired (the code — not a careLink — remains the credential; schedules still gate live access).
 * One row per (caregiver, code); `patientUserId` is resolved at add-time for listing convenience.
 */
const caregiverLinks = defineTable({
  caregiverUserId: v.id("users"),
  code: v.string(),
  patientUserId: v.id("users"),
  createdAt: v.number(),
})
  .index("by_caregiver", ["caregiverUserId"])
  .index("by_caregiver_code", ["caregiverUserId", "code"])
  .index("by_patient", ["patientUserId"]);

const careShared = defineTable({
  patientUserId: v.id("users"),
  quickFoods: v.optional(v.array(v.string())),
  /**
   * The same list WITH carbs, in the same order. `quickFoods` (names only) is kept in lockstep for
   * app versions that predate carbs on quick foods; new clients read this and fall back to names.
   */
  quickFoodItems: v.optional(v.array(v.object({ name: v.string(), carbs: v.optional(v.number()) }))),
  /**
   * The Food page's Favorites (name + carbs, in display order). Separate from the old Quick Lookup
   * list above on purpose: Favorites start EMPTY and only hold what someone hearts. The old list is
   * left as it was (older app versions still read it).
   */
  favoriteFoods: v.optional(v.array(v.object({ name: v.string(), carbs: v.optional(v.number()) }))),
  emergencyContacts: v.optional(
    v.array(
      v.object({
        id: v.string(),
        name: v.string(),
        phone: v.string(),
        relation: v.string(),
        // The ONE contact the emergency banner's one-tap text targets (at most one per circle).
        primary: v.optional(v.boolean()),
      }),
    ),
  ),
  updatedAt: v.number(),
}).index("by_patient", ["patientUserId"]);

// ─── Care Circle shared log bucket (Phase 2) ─────────────────────────────────────────────────
// One authored bucket per patient. Every care-circle member (patient, co-guardians, and external
// code holders with the `log` grant) writes here with their own identity; every viewer reads the
// merged stream. `clientId` is the device-generated entry id — the idempotency key so migration
// and retries never duplicate. Because the mobile app already reads foodLog/insulinLog from one
// place (AuthContext), sourcing them here gives the whole app multi-author logs for free.

const careFoodLogs = defineTable({
  patientUserId: v.id("users"),
  authorUserId: v.optional(v.id("users")), // absent when authored via an external access code
  /**
   * The access code that wrote this entry, when it came from a code session. Without this an
   * accountless code session had NO identity recorded, so its own device couldn't tell its entries
   * apart from anyone else's — every screen fell back to the code's label, which reads as broken when
   * a code happens to be named something like "me". Never displayed; used only to decide whether the
   * viewing device is the one that wrote the entry.
   */
  authorCode: v.optional(v.string()),
  authorName: v.string(),
  clientId: v.string(),
  timestamp: v.string(),
  foodName: v.string(),
  estimatedCarbs: v.number(),
  insulinUnits: v.number(),
  confidence: v.union(v.literal("high"), v.literal("medium"), v.literal("low")),
  fromPhoto: v.boolean(),
  photoUri: v.optional(v.string()),
  /**
   * The meal photo, uploaded to Convex file storage (careLogs.generateFoodPhotoUploadUrl +
   * attachFoodPhoto) — unlike `photoUri`, which is a file path on the logging device. The file is
   * deleted when it's replaced, or with the last entry using it (delete, clear, the FOOD_CAP prune).
   */
  photoStorageId: v.optional(v.id("_storage")),
  // Optional nutrition context from the AI analysis (fat/protein grams + absorption speed).
  fatGrams: v.optional(v.number()),
  proteinGrams: v.optional(v.number()),
  absorption: v.optional(v.union(v.literal("fast"), v.literal("medium"), v.literal("slow"))),
  createdAt: v.number(),
  edited: v.optional(v.boolean()), // true once a viewer has edited this entry in place
})
  .index("by_patient_time", ["patientUserId", "timestamp"])
  .index("by_patient_client", ["patientUserId", "clientId"])
  .index("by_photo", ["photoStorageId"]);

const careInsulinLogs = defineTable({
  patientUserId: v.id("users"),
  authorUserId: v.optional(v.id("users")),
  /**
   * The access code that wrote this entry, when it came from a code session. Without this an
   * accountless code session had NO identity recorded, so its own device couldn't tell its entries
   * apart from anyone else's — every screen fell back to the code's label, which reads as broken when
   * a code happens to be named something like "me". Never displayed; used only to decide whether the
   * viewing device is the one that wrote the entry.
   */
  authorCode: v.optional(v.string()),
  authorName: v.string(),
  clientId: v.string(),
  timestamp: v.string(),
  units: v.number(),
  type: v.union(v.literal("bolus"), v.literal("correction"), v.literal("manual"), v.literal("basal")),
  note: v.optional(v.string()),
  foodLogId: v.optional(v.string()),
  insulinType: v.optional(v.string()),
  recommendedUnits: v.optional(v.number()),
  manualOverride: v.optional(v.boolean()),
  createdAt: v.number(),
  edited: v.optional(v.boolean()),
})
  .index("by_patient_time", ["patientUserId", "timestamp"])
  .index("by_patient_client", ["patientUserId", "clientId"]);

/**
 * Finger sticks (blood-glucose meter checks) in the Care Circle shared log bucket. Same authorship and
 * idempotency model as careFoodLogs/careInsulinLogs (`clientId` is the device-generated entry id).
 * `cgm*` is the CGM reading the logging device matched to this moment, stored as it was seen so the
 * comparison never shifts if CGM history is later re-synced. Read-only context for the user: these
 * values are never an input to dose math.
 */
const careFingerSticks = defineTable({
  patientUserId: v.id("users"),
  authorUserId: v.optional(v.id("users")),
  authorCode: v.optional(v.string()),
  authorName: v.string(),
  clientId: v.string(),
  timestamp: v.string(),
  /** Meter reading, mg/dL. */
  glucose: v.number(),
  cgmGlucose: v.optional(v.number()),
  cgmTimestamp: v.optional(v.string()),
  cgmTrend: v.optional(v.string()),
  reason: v.optional(
    v.union(
      v.literal("seemed_off"),
      v.literal("symptoms"),
      v.literal("before_dosing"),
      v.literal("new_sensor"),
      v.literal("routine"),
    ),
  ),
  note: v.optional(v.string()),
  createdAt: v.number(),
})
  .index("by_patient_time", ["patientUserId", "timestamp"])
  .index("by_patient_client", ["patientUserId", "clientId"]);

/**
 * Medicine given (convex/careLogs.ts, "Log Medicine"): Tylenol for a fever, a steroid, cough syrup.
 * Context for doctors when a spike has no other reason. Informational only: never read by dose math.
 * `ndc` / `source` record how the product was identified (barcode lookup, label photo, or typed).
 */
const careMedicineLogs = defineTable({
  patientUserId: v.id("users"),
  authorUserId: v.optional(v.id("users")),
  authorCode: v.optional(v.string()),
  authorName: v.string(),
  clientId: v.string(),
  timestamp: v.string(),
  /** What was given, as the family knows it ("Children's Tylenol"). */
  name: v.string(),
  /** Active ingredient and strength from the bottle, when scanned ("Acetaminophen 160 mg/5 mL"). */
  detail: v.optional(v.string()),
  /** How much was given, as typed ("5 mL", "1 tablet"). */
  amount: v.optional(v.string()),
  /** Why ("Fever 101.2"). */
  reason: v.optional(v.string()),
  source: v.optional(v.union(v.literal("barcode"), v.literal("label"), v.literal("typed"))),
  ndc: v.optional(v.string()),
  createdAt: v.number(),
})
  .index("by_patient_time", ["patientUserId", "timestamp"])
  .index("by_patient_client", ["patientUserId", "clientId"]);

/**
 * Handoff notes (convex/handoff.ts): a short note to whoever takes over next. A family account
 * writes to caregivers (optionally only some access codes); a caregiver code writes back to the
 * family. Only the newest note per audience is kept; it is shown for 24 hours. `seen` records who
 * opened it, so the family sees "Holly saw it at 8:02 AM".
 */
const handoffNotes = defineTable({
  patientUserId: v.id("users"),
  audience: v.union(v.literal("caregivers"), v.literal("family")),
  text: v.string(),
  fromName: v.string(),
  fromUserId: v.optional(v.id("users")),
  fromCode: v.optional(v.string()),
  /** For audience "caregivers": only these access codes (empty or absent = every caregiver). */
  recipientCodes: v.optional(v.array(v.string())),
  createdAt: v.number(),
  seen: v.array(v.object({ name: v.string(), at: v.number() })),
}).index("by_patient_audience", ["patientUserId", "audience", "createdAt"]);

/**
 * The assistant chat, one document per person per local day (convex/assistantChat.ts). PRIVATE to
 * its owner: `owner` is "u:<userId>" for an account or "c:<access code>" for a code session
 * (grandma, the school nurse, Child Mode). Nobody else can list or read it.
 */
/**
 * The Care Plan (convex/carePlan.ts): what the family wants caregivers to do for a low or a high,
 * where the glucagon and supplies are, and any notes. One per circle; the family edits it, caregiver
 * codes (the school nurse, grandma) read it. Free text the family writes from their doctor's plan.
 */
const carePlans = defineTable({
  patientUserId: v.id("users"),
  low: v.string(),
  high: v.string(),
  supplies: v.string(),
  notes: v.string(),
  /** Minutes until the recheck after a treated low (the caregiver's timer). Absent = 15. */
  recheckMinutes: v.optional(v.number()),
  updatedAt: v.number(),
  updatedByName: v.string(),
}).index("by_patient", ["patientUserId"]);

/**
 * Day recaps (convex/schoolRecap.ts): a caregiver code (the school nurse) sends the family a recap of
 * its hours, now or when its school hours end, with an optional note. Only the window and the note are
 * stored; each parent's phone builds the numbers from the readings and logs it already has.
 */
const schoolRecaps = defineTable({
  patientUserId: v.id("users"),
  code: v.string(),
  fromName: v.string(),
  note: v.string(),
  windowStartMs: v.number(),
  windowEndMs: v.number(),
  sendAt: v.number(),
  sentAt: v.optional(v.number()),
  scheduledId: v.optional(v.id("_scheduled_functions")),
  createdAt: v.number(),
  seen: v.array(v.object({ userId: v.id("users"), name: v.string(), at: v.number() })),
})
  .index("by_patient", ["patientUserId", "createdAt"])
  .index("by_code", ["code", "createdAt"]);

/**
 * CGM sensors (convex/sensor.ts): one row per sensor put on, newest is the current one. Shared by the
 * whole circle so everyone sees the same countdown. Libre rows come in by themselves from the readings;
 * Dexcom rows come from the family (asked at connect, a New sensor tap, or a confirmed reading gap).
 */
const sensorSessions = defineTable({
  patientUserId: v.id("users"),
  kind: v.union(v.literal("g7"), v.literal("g7_15"), v.literal("g6"), v.literal("libre14"), v.literal("libre15")),
  startedAt: v.number(),
  endedAt: v.optional(v.number()),
  /** Stopped before its time (failed or fell off): the app points to the maker's replacement page. */
  endedEarly: v.optional(v.boolean()),
  /** Where it went on ("Left arm"), for rotating sites. */
  site: v.optional(v.string()),
  /** From scanning the sensor's barcode: product number, serial (for replacement claims), Dexcom's
   * pairing code, and its expiration date (YYYY-MM-DD). */
  gtin: v.optional(v.string()),
  serial: v.optional(v.string()),
  pairingCode: v.optional(v.string()),
  expiresOn: v.optional(v.string()),
  source: v.union(v.literal("manual"), v.literal("detected"), v.literal("libre")),
  setByName: v.string(),
  /** The setter's clock (minutes east of UTC), for the 8 PM night-before reminder. */
  tzOffsetMinutes: v.number(),
  reminderId: v.optional(v.id("_scheduled_functions")),
  createdAt: v.number(),
}).index("by_patient", ["patientUserId", "startedAt"]);

/** Sensors left in the box, per circle (counts down with each new sensor; absent = not tracked). */
const sensorSupplies = defineTable({
  patientUserId: v.id("users"),
  sensorsLeft: v.number(),
  updatedAt: v.number(),
}).index("by_patient", ["patientUserId"]);

/**
 * Meal high heads-up settings, per circle (convex/mealHigh.ts). Absent = on, at 250 mg/dL. Only the
 * family changes it; it never touches the dose math.
 */
const mealHighPrefs = defineTable({
  patientUserId: v.id("users"),
  enabled: v.boolean(),
  high: v.number(),
  updatedAt: v.number(),
}).index("by_patient", ["patientUserId"]);

/**
 * Each person's Glucose-screen shortcuts, in their order. Keyed like chat history: "u:<userId>" for
 * an account, "c:<CODE>" for an access-code session. Ids are the app's shortcut keys (utils/shortcuts).
 */
const userShortcuts = defineTable({
  owner: v.string(),
  ids: v.array(v.string()),
  updatedAt: v.number(),
}).index("by_owner", ["owner"]);

const assistantChats = defineTable({
  owner: v.string(),
  /** Local calendar day on the phone, YYYY-MM-DD. */
  day: v.string(),
  messages: v.array(
    v.object({
      id: v.string(),
      role: v.union(v.literal("user"), v.literal("assistant")),
      text: v.string(),
      /** Epoch ms. */
      at: v.number(),
    }),
  ),
  updatedAt: v.number(),
}).index("by_owner_day", ["owner", "day"]);

/**
 * Lab results for a patient (care-circle bucket): typed in, read from a photo and confirmed, or
 * pulled from MyChart. Shown under the A1C card next to the app's estimate.
 */
const labResults = defineTable({
  patientUserId: v.id("users"),
  clientId: v.string(),
  authorUserId: v.optional(v.id("users")),
  authorName: v.string(),
  /** a1c | tsh | celiac | glucose | other */
  test: v.string(),
  /** Display name, e.g. "Hemoglobin A1c" or what the lab called it. */
  name: v.string(),
  value: v.optional(v.number()),
  /** For results that aren't a number ("Negative"). */
  valueText: v.optional(v.string()),
  unit: v.optional(v.string()),
  refRange: v.optional(v.string()),
  /** Local calendar date the sample was drawn, YYYY-MM-DD. */
  takenOn: v.string(),
  source: v.union(v.literal("manual"), v.literal("photo"), v.literal("mychart")),
  /** MyChart (FHIR Observation) id, so a re-import never duplicates. */
  externalId: v.optional(v.string()),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_patient_client", ["patientUserId", "clientId"])
  .index("by_patient_taken", ["patientUserId", "takenOn"])
  .index("by_patient_external", ["patientUserId", "externalId"]);

/**
 * Insulin pens in use (Insulin page → Pens). One row per pen: which insulin, an optional name
 * ("Home", "School"), the local calendar date it was opened, and how many days it's good for once
 * opened (prefilled from the label, editable). Ending a pen keeps the row for History. Shared in the
 * circle bucket like the logs; `clientId` is the device id and the edit/delete key.
 */
const carePens = defineTable({
  patientUserId: v.id("users"),
  authorUserId: v.optional(v.id("users")),
  authorCode: v.optional(v.string()),
  authorName: v.string(),
  clientId: v.string(),
  /** Insulin chip label, e.g. "Humalog · 100 u/mL" (same labels as Insulin Settings). */
  insulinLabel: v.string(),
  /** Pen or vial; missing = pen (every countdown from before vials). */
  form: v.optional(v.union(v.literal("pen"), v.literal("vial"))),
  name: v.optional(v.string()),
  /** Local calendar date, YYYY-MM-DD. */
  openedOn: v.string(),
  goodForDays: v.number(),
  endedOn: v.optional(v.string()),
  endReason: v.optional(
    v.union(
      v.literal("used_up"),
      v.literal("lost"),
      v.literal("damaged"),
      v.literal("temperature"),
      v.literal("reached_limit"),
      v.literal("other"),
    ),
  ),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_patient_opened", ["patientUserId", "openedOn"])
  .index("by_patient_client", ["patientUserId", "clientId"]);

// ─── Care Circle direct messaging ────────────────────────────────────────────────────────────
// In-app messaging between ANY two participants of one patient's circle: guardian (owner or
// co-guardian) ↔ access code (kid/caregiver), code ↔ code, and guardian ↔ guardian (co-guardians).
// A participant is an "endpoint": `user:<userId>` for a guardian, `code:<CODE>` for an access code
// (a nurse account viewing via a code messages AS that code). A thread is the two endpoint keys
// sorted + joined by "|" — DERIVED from the circle roster, so the threads for a new code (or a
// newly linked co-guardian) exist for everyone the moment it's created, before it's ever used. `senderKey` is the author's endpoint; `read` = the recipient (the other
// endpoint) has seen it. Messaging is always-on (ignores the `chat` grant); code endpoints stay
// gated by the schedule window (`careAccessAllowed`). Circles are tiny, so reads scan by_patient.
const careMessages = defineTable({
  patientUserId: v.id("users"),
  threadKey: v.string(),
  senderKey: v.string(),
  /** Snapshot of the sender's display name at send time (byline in the thread). */
  senderName: v.string(),
  text: v.string(),
  /** True once the recipient endpoint has opened the thread. */
  read: v.boolean(),
  createdAt: v.number(),
})
  .index("by_thread", ["patientUserId", "threadKey", "createdAt"])
  .index("by_patient", ["patientUserId"]);

// ─── Push notifications (alerts that arrive with the app CLOSED) ─────────────────────────────
// Everything before this shipped as LOCAL notifications, which only fire while the app is running.
// These tables let the BACKEND decide to notify: one row per device (`pushTokens`), plus per-patient
// cooldown state so a sustained out-of-range glucose doesn't re-alert every cron tick.
//
// Per-type toggles live HERE, server-side, and not on the device — the server is what decides whether
// to send, so device-local toggles would be invisible to it (see PREBUILD_PLAN_01 §2.2a).
// `glucoseUrgent` is the only category eligible for iOS Critical Alerts; that narrow scope is what we
// declared to Apple in the entitlement request, so keep the others standard.
const pushPrefs = v.object({
  glucoseUrgent: v.boolean(),
  /** Legacy shared High&Low toggle — still on old rows; readers use it as the split default. */
  glucoseHighLow: v.optional(v.boolean()),
  glucoseHigh: v.optional(v.boolean()),
  glucoseLow: v.optional(v.boolean()),
  riseFast: v.optional(v.boolean()),
  fallFast: v.optional(v.boolean()),
  careLog: v.boolean(),
  messages: v.boolean(),
  doctor: v.boolean(),
  /** The night-before "sensor ends tomorrow" reminder. Absent = on. */
  sensor: v.optional(v.boolean()),
});

/**
 * One row per device. A device belongs to EITHER a signed-in guardian (`userId`) or an access-code
 * session (`code`) — the same two identity kinds the rest of the app uses. `disabledAt` is set when
 * Expo reports the token is dead (app uninstalled), so we stop sending to it.
 */
const pushTokens = defineTable({
  token: v.string(),
  userId: v.optional(v.id("users")),
  code: v.optional(v.string()),
  platform: v.string(),
  prefs: pushPrefs,
  /** Per-device custom alert sounds (bundled filenames) by group; absent = system default.
   *  `glucose` is the legacy shared High&Low slot kept as the split slots' fallback. */
  sounds: v.optional(
    v.object({
      glucose: v.optional(v.string()),
      glucoseHigh: v.optional(v.string()),
      glucoseLow: v.optional(v.string()),
      riseFast: v.optional(v.string()),
      fallFast: v.optional(v.string()),
      urgent: v.optional(v.string()),
      messages: v.optional(v.string()),
    }),
  ),
  createdAt: v.number(),
  updatedAt: v.number(),
  disabledAt: v.optional(v.number()),
})
  .index("by_token", ["token"])
  .index("by_user", ["userId"])
  .index("by_code", ["code"]);

/** Per-patient, per-kind send cooldown so a sustained low doesn't alert on every ingest tick. */
const pushAlertState = defineTable({
  patientUserId: v.id("users"),
  kind: v.string(),
  lastSentAt: v.number(),
  lastValue: v.optional(v.number()),
}).index("by_patient_kind", ["patientUserId", "kind"]);

/**
 * An adult's wait-window hold on the caregiver emergency alert: the urgent push to ACCESS-CODE
 * devices is deferred until `fireAt` unless the adult confirms "I am OK" (→ canceled) or taps
 * "Alert them now" / the failsafe fires it early (→ fired). At most one pending row per patient.
 */
const emergencyWaits = defineTable({
  patientUserId: v.id("users"),
  kind: v.string(), // urgent_low | urgent_high
  value: v.number(),
  minutes: v.number(),
  createdAt: v.number(),
  fireAt: v.number(),
  status: v.union(v.literal("pending"), v.literal("fired"), v.literal("canceled")),
}).index("by_patient_status", ["patientUserId", "status"]);

/** One row per doctor access code: optional full patient payload (after sync), always carries messages thread. */
export default defineSchema({
  users,
  patientProfiles,
  doseSettingsAudit,
  patientGuardianPins,
  patientCgmConnections,
  patientDexcomCredentials,
  patientLibreCredentials,
  patientGlucoseReadings,
  cgmSyncState,
  cgmIngestHealth,
  careLinks,
  careInvites,
  careAccessCodes,
  careSettings,
  careShared,
  caregiverLinks,
  careFoodLogs,
  careInsulinLogs,
  careFingerSticks,
  careMedicineLogs,
  carePens,
  labResults,
  assistantChats,
  userShortcuts,
  carePlans,
  sensorSessions,
  sensorSupplies,
  mealHighPrefs,
  schoolRecaps,
  handoffNotes,
  careMessages,
  pushTokens,
  pushAlertState,
  emergencyWaits,
  doctorAccounts,
  doctorInvites,
  doctorOrganizations,
  doctorLicenseKeys,
  doctorEmailCodes,
  doctorAuthThrottle,
  rateLimits,
  doctorSessions,
  doctorAlerts,
  doctorAccessLogs,
  doctorPatientLinks,
  portalTrialPasses,
  doctorPortalState: defineTable({
    accessCode: v.string(),
    messages: v.array(doctorMessage),
    profile: v.optional(profile),
    glucoseReadings: v.optional(v.array(glucoseReading)),
    insulinLog: v.optional(v.array(v.any())),
    foodLog: v.optional(v.array(v.any())),
    alertPreferences: v.optional(alertPreferences),
    /** A doctor-proposed change awaiting caregiver confirmation (cleared once decided). */
    therapyProposal: v.optional(therapyProposal),
    /** Outcome of the most recent proposal, shown back to the doctor portal. */
    therapyDecision: v.optional(therapyDecision),
    /** Chronological log of treatment-setting changes (oldest→newest), for trend comparison. */
    settingsHistory: v.optional(v.array(settingsChange)),
    /** Lab-measured A1C recorded by a doctor in the portal (doctor-owned; survives syncs). */
    labA1c: v.optional(labA1c),
    syncedAt: v.optional(v.string()),
  }).index("by_accessCode", ["accessCode"]),
});
