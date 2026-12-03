/**
 * THE APP MAP — the chat assistant's knowledge of Glucose Guardian itself, so "where is..." and
 * "how do I..." questions get a real answer (a short tap path) instead of "I can't help with that".
 *
 * EXTREMELY LIGHTWEIGHT ON PURPOSE: this string rides EVERY chat message's system prompt (~500
 * tokens on a prompt that already measures ~2,800), and a size-guard test in routes/chat.test.ts
 * fails if it grows past its budget. Its job is WHERE things are plus one clause of what they do;
 * the deep how-to lives in the app's Help Mode, which the last line hands off to. It sits in the
 * prompt's STABLE PREFIX (before the live health snapshot) so OpenAI's automatic prefix caching
 * keeps repeat messages in a conversation close to free.
 *
 * KEEP IN SYNC with the app: hand-distilled from artifacts/mobile/utils/helpScripts.ts (the Help
 * Mode scripts, the maintained inventory of every page). When an update adds, renames or moves
 * something users could ask about, update this map in the same change — it deploys with the next
 * push to master (api auto-deploy), needs no OTA, and reaches every installed app version at once.
 */
export const APP_MAP = `THE APP (when asked where something is or how to use it, answer with a short tap path, like "Dashboard tab, then Care Circle under Care Team"):
• Bottom tabs: Glucose, Insulin, Food, Logs, Chat, Dashboard.
• Glucose: live reading and trend, the graph (3 to 24 hours; icons are logged doses and meals), the CGM chip (connect Dexcom or Libre, sensor days left), My Shortcuts, recheck timer.
• Insulin: the dose calculator. Top row picks the insulin. Type carbs; rings show carbs and insulin still working; math and meter override live under the Tap to view line. The My Insulin row below shows pens and vials with days left; tap it to manage. Predict, "I Just Took This Dose".
• Logs: the day by day record; tap entries to edit or delete; Add Entry backfills doses, meals, finger sticks and medicine (scan the bottle).
• Food: photo or barcode scan to count carbs, search by name, log meals, Favorites.
• Chat: this assistant. Messages is real people: doctor and care circle threads. History shows past days.
• Dashboard: rows on the page itself: Insulin Settings (carb ratio, target, correction factor, time-of-day overrides). Activity Log. A1C (estimate plus lab results). Shortcuts (the Glucose screen's quick buttons). Under Alerts: Notifications, Alert Thresholds (the low and high lines), Emergency Contacts. Under Care Team: Care Circle (invite a co-guardian; access codes for sitters, the school nurse with school hours, or a Child code for the child's phone) and Doctor Office (link your doctor with a code; Visit Summary report). Sensor (countdown, New sensor). Care Plan (steps caregivers follow). Day Recap (caregiver day summary). Handoff (caregiver morning catch-up). What's new. The profile photo opens Settings (profile, light or dark, sign out).
• Child and limited code sessions may not see every tab or button.
• Not in this list? Do not guess: suggest Help Mode (Dashboard tab, then the Help button), which walks through every page on the screen. Never invent features or settings.`;
