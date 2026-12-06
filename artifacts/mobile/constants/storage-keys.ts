/** Used by AuthContext on Convex sign-in / logout so glucose state cannot leak across accounts. */
export const GLUCOSE_HISTORY_STORAGE_KEY = "@gluco_guardian_history";
export const GLUCOSE_SETTINGS_STORAGE_KEY = "@gluco_guardian_settings";

/**
 * Device-local appearance preference ("system" | "light" | "dark"). Intentionally NOT account-scoped
 * and NEVER cleared on sign-out — appearance is a device preference that must survive sign-out/sign-in.
 */
export const THEME_PREFERENCE_STORAGE_KEY = "@glucose_guardian_theme_preference";

/**
 * Device-local Home glucose graph display mode ("line" | "dots"). Intentionally NOT account-scoped
 * and NEVER cleared on sign-out — same persistence model as appearance preferences.
 */
export const GLUCOSE_GRAPH_DISPLAY_MODE_STORAGE_KEY = "@glucose_guardian_graph_display_mode";

/**
 * Dose calculator's selected insulin type (a profile insulinTypes chip label). Device-local UI
 * default only — validated against the signed-in profile's configured insulins on every load, so a
 * stale value from another account simply falls back to that profile's default.
 */
export const DOSE_INSULIN_TYPE_STORAGE_KEY = "@gluco_guardian_dose_insulin_type";

/**
 * Food page Quick Lookup chips (string[] of food names). Device-local convenience list seeded from
 * the built-in defaults; user saves push new items to the front at a fixed list length.
 */
export const QUICK_FOODS_STORAGE_KEY = "@gluco_guardian_quick_foods";

/** Device-level: the id of the newest release note this device has already shown (What's new). */
export const WHATS_NEW_SEEN_STORAGE_KEY = "@gluco_guardian_whats_new_seen";

/** Device-level: which Food page Quick Lookup tab was used last ("recent" | "favorites"). */
export const FOOD_QUICK_TAB_STORAGE_KEY = "@gluco_guardian_food_quick_tab";

/**
 * Favorites (Food page). Replaces the old Quick Lookup list on screen; a NEW key on purpose so
 * Favorites start empty — the old `QUICK_FOODS_STORAGE_KEY` list is no longer shown.
 */
export const FAVORITE_FOODS_STORAGE_KEY = "@gluco_guardian_favorite_foods";

/**
 * Device-level: set once this device has had its automatic first-entry Help Mode walkthrough (or
 * predates the feature — devices that cold-start already signed in are seeded silently). While set,
 * Help Mode never opens by itself again on this device; the Dashboard's Help button still works.
 * Intentionally NOT cleared on sign-out: "first time" is per DEVICE, not per account.
 */
export const HELP_INTRO_SEEN_STORAGE_KEY = "@gluco_guardian_help_intro_seen";

/**
 * Device-level: "1" hides the sensor countdown line on the Glucose page's CGM chip (the wordless
 * corner switch in Dashboard → Sensor). Display-only: sensor data, dates and reminders are never
 * touched, so clearing this shows the sensor's REAL remaining time again. Absent = shown.
 */
export const SENSOR_COUNTDOWN_HIDDEN_STORAGE_KEY = "@gluco_guardian_sensor_countdown_hidden";
