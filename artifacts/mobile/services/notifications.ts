import Constants, { ExecutionEnvironment } from "expo-constants";
import { mintDeepLinkNonce } from "@/utils/deepLinkGate";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { Platform } from "react-native";

const isWeb = Platform.OS === "web";

if (!isWeb) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });
}

export async function registerNotificationCategories() {
  if (isWeb) return;
  await Notifications.setNotificationCategoryAsync("GLUCOSE_ALERT", [
    {
      identifier: "REPLY",
      buttonTitle: "Reply",
      textInput: {
        submitButtonTitle: "Send",
        placeholder: "Type a message to the chat...",
      },
    },
    {
      identifier: "DISMISS",
      buttonTitle: "Dismiss",
    },
  ]);
}

export interface NotificationPermissionStatus {
  granted: boolean;
  soundEnabled: boolean;
  criticalAlertsEnabled: boolean;
  canAskAgain: boolean;
  /** iOS is showing the "Notification Settings" link into our own in-app alert preferences. */
  appSettingsLinkEnabled: boolean;
}

/**
 * The iOS options we ask for. Requested as ONE full set at first prompt because iOS only shows the
 * system dialog once — anything omitted here can't be granted later without the user going to
 * Settings. This is a build-time-critical decision (see PREBUILD_PLAN_01 §2.1).
 *
 * - `provideAppNotificationSettings` adds a "Notification Settings" row under
 *   iOS Settings → Notifications → Glucose Guardian that deep-links into OUR alert preferences screen.
 * - `allowCriticalAlerts` only takes effect once Apple grants the critical-alerts entitlement
 *   (applied for 2026-07-23); until then iOS ignores it and the rest still work.
 */
const IOS_PERMISSION_OPTIONS = {
  allowAlert: true,
  allowSound: true,
  allowBadge: true,
  allowCriticalAlerts: true,
  provideAppNotificationSettings: true,
} as const;

export async function getNotificationPermissionStatus(): Promise<NotificationPermissionStatus> {
  if (isWeb) {
    return {
      granted: false,
      soundEnabled: false,
      criticalAlertsEnabled: false,
      canAskAgain: false,
      appSettingsLinkEnabled: false,
    };
  }
  const perms = await Notifications.getPermissionsAsync();
  const granted = perms.status === "granted";
  const soundEnabled = granted && (perms.ios?.allowsSound !== false);
  const criticalAlertsEnabled = granted && (perms.ios?.allowsCriticalAlerts === true);
  const canAskAgain = perms.canAskAgain;
  const appSettingsLinkEnabled = granted && perms.ios?.providesAppNotificationSettings === true;
  return { granted, soundEnabled, criticalAlertsEnabled, canAskAgain, appSettingsLinkEnabled };
}

export async function requestNotificationPermissions(): Promise<boolean> {
  if (isWeb) return false;
  const existing = await Notifications.getPermissionsAsync();
  if (existing.status === "granted") return true;
  const { status } = await Notifications.requestPermissionsAsync({ ios: { ...IOS_PERMISSION_OPTIONS } });
  return status === "granted";
}

/**
 * This device's Expo push token — the address the BACKEND sends alerts to, which is what makes them
 * arrive with the app closed. Returns null on web, in a simulator, or when permission isn't granted.
 * Needs the EAS projectId, which the push service uses to route to the right app credentials.
 */
export async function getExpoPushToken(): Promise<string | null> {
  if (isWeb) return null;
  // Expo Go must NOT register for push: it CAN fetch a working token of its own, which the backend
  // would then deliver to alongside the real app's — every alert arriving doubled (once to Glucose
  // Guardian, once to Expo Go). Dev sessions run without push; standalone builds are unaffected.
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return null;
  try {
    const projectId =
      Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? undefined;
    if (!projectId) return null;
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    return data ?? null;
  } catch {
    // No credentials (simulator) or offline — the app still works, just without push.
    return null;
  }
}

/**
 * Android needs channels declared before a notification can use them; the ids must match what the
 * server sets in the push payload (`buildExpoMessage` in convex/pushLogic.ts). No-op on iOS.
 */
export async function registerAndroidChannels() {
  if (isWeb || Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync("default", {
    name: "Alerts",
    importance: Notifications.AndroidImportance.HIGH,
    sound: "default",
  });
  await Notifications.setNotificationChannelAsync("glucose-urgent", {
    name: "Urgent glucose",
    importance: Notifications.AndroidImportance.MAX,
    sound: "default",
    bypassDnd: true,
  });
}

export async function requestCriticalAlerts(): Promise<boolean> {
  if (isWeb) return false;
  const { status, ios } = await Notifications.requestPermissionsAsync({ ios: { ...IOS_PERMISSION_OPTIONS } });
  if (status !== "granted") return false;
  return ios?.allowsCriticalAlerts === true;
}

export type GlucoseAlertStatus =
  | "critically_low"
  | "low"
  | "high"
  | "critically_high";

export async function scheduleGlucoseAlert(params: {
  childName: string;
  glucose: number;
  status: GlucoseAlertStatus;
  trendLabel: string;
}) {
  if (isWeb) return;
  const { childName, glucose, status, trendLabel } = params;
  const isHigh = status === "high" || status === "critically_high";
  const isCritical = status === "critically_low" || status === "critically_high";

  const title = isCritical
    ? `🚨 ${childName}'s glucose is ${isHigh ? "Critically High" : "Critically Low"}`
    : `⚠️ ${childName}'s glucose is ${isHigh ? "High" : "Low"}`;

  const trendNote =
    trendLabel !== "Stable" ? ` and ${trendLabel.toLowerCase()}` : "";
  const body = isHigh
    ? `${glucose} mg/dL${trendNote}. Tap Reply to send instructions.`
    : `${glucose} mg/dL${trendNote}. Needs attention now. Tap Reply to respond.`;

  await Notifications.scheduleNotificationAsync({
    content: {
      title,
      body,
      categoryIdentifier: "GLUCOSE_ALERT",
      data: { glucose, status, childName },
      sound: true,
    },
    trigger: null,
  });
}

/** Local trend alert (rising/falling fast) — fired per new fast-trending reading while app is open. */
export async function scheduleTrendAlert(params: {
  childName: string;
  glucose: number;
  direction: "rise" | "fall";
}) {
  if (isWeb) return;
  const { childName, glucose, direction } = params;
  const title =
    direction === "rise" ? `📈 ${childName}'s glucose is rising fast` : `📉 ${childName}'s glucose is falling fast`;
  const body =
    direction === "rise"
      ? `${glucose} mg/dL and climbing quickly. Keep an eye on it.`
      : `${glucose} mg/dL and dropping quickly. Check in soon.`;
  await Notifications.scheduleNotificationAsync({
    content: { title, body, data: { kind: "glucose_trend", glucose, direction }, sound: true },
    trigger: null,
  });
}

export async function scheduleDoctorMessageNotification(params: {
  doctorName?: string;
  count: number;
  preview: string;
}) {
  if (isWeb) return;
  const { doctorName, count, preview } = params;
  const from = doctorName?.trim() ? doctorName.trim() : "your care team";
  const title = count > 1 ? `${count} new messages from ${from}` : `New message from ${from}`;
  const body = preview.trim().length > 0 ? preview.trim() : "Tap to read in Glucose Guardian.";
  await Notifications.scheduleNotificationAsync({
    content: { title, body, data: { kind: "doctor_message" }, sound: true },
    trigger: null,
  });
}

export async function scheduleTreatmentProposalNotification(params: {
  doctorName?: string;
  summary: string;
}) {
  if (isWeb) return;
  const from = params.doctorName?.trim() ? params.doctorName.trim() : "Your care team";
  await Notifications.scheduleNotificationAsync({
    content: {
      title: `${from} proposed a treatment change`,
      body: `${params.summary.replace(/[.\s]+$/, "")}. Review and approve in the app.`,
      data: { kind: "treatment_proposal" },
      sound: true,
    },
    trigger: null,
  });
}

function buildNotificationPrompt(
  data: Record<string, unknown>,
  actionIdentifier: string,
  userText?: string
): string {
  // REPLY action: user typed their own message — prepend notification context
  if (actionIdentifier === "REPLY" && userText?.trim()) {
    return userText.trim();
  }

  // Default tap: build a contextual prompt from the notification data
  const glucose = typeof data?.glucose === "number" ? data.glucose : null;
  const status = typeof data?.status === "string" ? data.status : null;
  const childName = typeof data?.childName === "string" ? data.childName : null;
  const nameStr = childName ? `${childName}'s` : "my";

  if (!glucose || !status) {
    return "I just got a glucose alert. What should I do?";
  }

  switch (status) {
    case "critically_high":
      return `${nameStr} glucose is critically high at ${glucose} mg/dL. This is urgent. What should I do right now?`;
    case "high":
      return `${nameStr} glucose is ${glucose} mg/dL which is high. What's the best way to bring it back into range?`;
    case "critically_low":
      return `${nameStr} glucose just hit ${glucose} mg/dL which is critically low. This needs immediate attention. What do I do?`;
    case "low":
      return `${nameStr} glucose is ${glucose} mg/dL and it's low. What should I eat or do to bring it back up safely?`;
    default:
      return `${nameStr} glucose alert just fired at ${glucose} mg/dL. Can you help me figure out what to do?`;
  }
}

/**
 * Insulin pen reminders (utils/pens → penReminders), scheduled on THIS device for 9 AM local on each
 * date. Replaces every pen reminder already scheduled, so calling it with the current list is always
 * safe (an ended or edited pen's old reminders go away). Never asks for permission — if this device
 * hasn't allowed notifications, it quietly does nothing.
 */
export async function syncPenReminders(
  reminders: { key: string; date: string; title: string; body: string }[],
  hour = 9,
): Promise<void> {
  if (isWeb) return;
  try {
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    for (const n of scheduled) {
      const data = (n.content.data ?? {}) as Record<string, unknown>;
      if (data.kind === "pen_reminder") await Notifications.cancelScheduledNotificationAsync(n.identifier);
    }
    const perm = await Notifications.getPermissionsAsync();
    if (perm.status !== "granted") return;
    const now = Date.now();
    for (const r of reminders) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(r.date);
      if (!m) continue;
      const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour, 0, 0);
      if (at.getTime() <= now) continue;
      await Notifications.scheduleNotificationAsync({
        content: { title: r.title, body: r.body, data: { kind: "pen_reminder", key: r.key }, sound: true },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: at,
          ...(Platform.OS === "android" ? { channelId: "default" } : {}),
        },
      });
    }
  } catch {
    /* reminders are best-effort; the Pens card still shows the countdown */
  }
}

/**
 * The recheck timer after a treated low: one phone notification at `at`. Returns its id (null when
 * notifications aren't allowed; the countdown card on the Glucose screen still shows).
 */
export async function scheduleRecheckReminder(params: { at: number; childName: string; minutes: number }): Promise<string | null> {
  if (isWeb) return null;
  try {
    const perm = await Notifications.getPermissionsAsync();
    if (perm.status !== "granted") return null;
    if (params.at <= Date.now()) return null;
    return await Notifications.scheduleNotificationAsync({
      content: {
        title: `Time to recheck ${params.childName}`,
        body: `${params.minutes} minutes since the low was treated. Check the number now.`,
        data: { kind: "recheck_timer" },
        sound: true,
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: new Date(params.at),
        ...(Platform.OS === "android" ? { channelId: "default" } : {}),
      },
    });
  } catch {
    return null;
  }
}

export async function cancelScheduledNotification(id: string | null | undefined): Promise<void> {
  if (isWeb || !id) return;
  try {
    await Notifications.cancelScheduledNotificationAsync(id);
  } catch {
    /* already fired or gone */
  }
}

export function handleNotificationResponse(
  response: Notifications.NotificationResponse
) {
  const { actionIdentifier, userText } = response;

  // DISMISS: do nothing
  if (actionIdentifier === "DISMISS") return;

  const data = (response.notification.request.content.data ?? {}) as Record<string, unknown>;
  const kind = typeof data.kind === "string" ? data.kind : null;

  // Doctor-comms notifications open the relevant screen rather than the AI chat.
  if (kind === "doctor_message") {
    router.push("/(tabs)/chat");
    return;
  }
  if (kind === "treatment_proposal") {
    router.push("/(tabs)/dashboard");
    return;
  }
  // Messages open the Chat page (thread list); care-log activity opens the Glucose page.
  if (kind === "care_message") {
    router.push("/(tabs)/chat");
    return;
  }
  if (kind === "care_log" || kind === "recheck_timer" || kind === "school_recap") {
    // The Glucose page shows the recheck countdown and the day recap sheet.
    router.push("/(tabs)");
    return;
  }
  if (kind === "pen_reminder") {
    router.push("/(tabs)/insulin");
    return;
  }

  if (
    actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER ||
    actionIdentifier === "REPLY"
  ) {
    // Glucose alerts NEVER auto-send to the chat anymore: land on the Glucose page carrying the
    // alert text + a ready-made prompt. The page shows a Dismiss / Send-to-chat popup (gated by
    // the "Send Alerts to Chat on open" toggle, and superseded by a pending wait-window confirm).
    const prompt = buildNotificationPrompt(data, actionIdentifier, userText);
    const body =
      response.notification.request.content.body ??
      response.notification.request.content.title ??
      "Glucose alert";
    router.push({
      pathname: "/(tabs)",
      params: { alertMsg: body, alertPrompt: prompt, alertTs: String(Date.now()), gate: mintDeepLinkNonce() },
    });
  }
}
