/**
 * Pure selection rules for the sign-out residue sweep — split from privacySweep.ts so
 * tests can import them without pulling in expo/AsyncStorage native modules.
 */
export const SWEEP_KEY_PREFIXES = [
  "@gluco_guardian_alert_prefs_code_",
  "@gluco_guardian_shortcuts:",
  "@gg_shared_photo_pending_",
  "@gg_shared_photo_shared_",
] as const;

export const SWEEP_EXACT_KEYS = ["@gluco_guardian_recheck_timer"] as const;

export const SWEEP_FILE_PREFIXES = ["profile_photo_", "gg_logs_", "gg_report_"] as const;

/** Which stored keys the sweep removes. */
export function keysToSweep(allKeys: readonly string[]): string[] {
  return allKeys.filter(
    (k) =>
      (SWEEP_EXACT_KEYS as readonly string[]).includes(k) ||
      SWEEP_KEY_PREFIXES.some((p) => k.startsWith(p)),
  );
}

/** Which documentDirectory file names the sweep deletes. */
export function filesToSweep(names: readonly string[]): string[] {
  return names.filter((n) => SWEEP_FILE_PREFIXES.some((p) => n.startsWith(p)));
}
