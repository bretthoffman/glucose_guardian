// Dark-clinical palette (feature/dark-clinical-ui). VISUAL ONLY — keys are unchanged so every
// existing `Colors[scheme]` / `COLORS` consumer keeps working; only the values changed. Both the
// `light` and `dark` palettes intentionally resolve to the same dark-clinical look for this pass
// (the Light/Dark/Automatic settings panel is a separate future package), but the structure is kept
// so a real light palette can be reintroduced under `light` without touching screens.
//
// Semantic accents map to the clinical set: brand blue (primary/active, from the logo), emerald (healthy), amber
// (warning/high), coral (low/critical). `*Light` tints are concat-safe 8-digit hex translucents.

const tintColorLight = "#3B9BFF";
const tintColorDark = "#3B9BFF";

/**
 * The logo's gradient (cyan into blue), left to right. Accent buttons, selected toggles and chips,
 * and the user's own chat bubbles fill with it (components/Shade AccentShade); everything else that
 * was the brand accent uses `COLORS.primary`, the solid blue in the middle of this ramp.
 */
export const BRAND_GRADIENT = ["#14C8F0", "#2F86FF", "#2F6BFF"] as const;

export const COLORS = {
  primary: "#2F80FF",
  primaryDark: "#1F5FD6",
  primaryLight: "#5CB8FF",
  accent: "#3B9BFF",
  accentLight: "#3B9BFF24",
  success: "#1FD18A",
  successLight: "#1FD18A24",
  warning: "#FF9F1C",
  warningLight: "#FF9F1C24",
  danger: "#FF5B57",
  dangerLight: "#FF5B5724",
  /** Medicine given (Log Medicine): a purple apart from every glucose and insulin color. */
  medicine: "#A78BFA",
  medicineLight: "#A78BFA24",
  navy: "#061124",
  navyMid: "#0B1830",
  navyLight: "#0E1D38",
  glucose: {
    low: "#FF5B57",
    lowRange: "#FF9F1C",
    normal: "#1FD18A",
    high: "#FF9F1C",
    veryHigh: "#FF5B57",
    /** No current reading — deliberately grey, so an absent value can never read as "in range". */
    stale: "#9AA5B1",
  },
};

// Dark-clinical structural palette (the approved baseline). Mirrors `theme.ts` darkColors.
const darkClinical = {
  text: "#F7F9FC",
  textSecondary: "#93A4BD",
  textMuted: "#75849B",
  background: "#061124",
  backgroundSecondary: "#0B1830",
  backgroundTertiary: "#0E1D38",
  card: "#0B1830",
  border: "rgba(120, 150, 190, 0.14)",
  tint: tintColorDark,
  tabIconDefault: "#75849B",
  tabIconSelected: tintColorDark,
  separator: "rgba(120, 150, 190, 0.14)",
};

// Light-clinical structural palette. Mirrors `theme.ts` lightColors so legacy `Colors[scheme]`
// screens and redesigned `useThemeColors()` screens render the same light look. Semantic health
// colors live in `COLORS` (above) and are shared across both appearances.
const lightClinical = {
  text: "#0E1A2B",
  textSecondary: "#4C5C72",
  textMuted: "#8190A4",
  background: "#EDF1F8",
  backgroundSecondary: "#FFFFFF",
  backgroundTertiary: "#F6F8FC",
  card: "#FFFFFF",
  border: "rgba(30, 55, 100, 0.12)",
  tint: tintColorLight,
  tabIconDefault: "#8190A4",
  tabIconSelected: tintColorLight,
  separator: "rgba(30, 55, 100, 0.10)",
};

export default {
  light: { ...lightClinical },
  dark: { ...darkClinical },
};
