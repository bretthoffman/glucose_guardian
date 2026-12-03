import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Dimensions, PixelRatio, Pressable, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { CgmChartCursorOverlay } from "@/components/CgmChartCursorOverlay";
import { useCgmChartCursorGesture } from "@/hooks/useCgmChartCursorGesture";
import { useChartPinchZoom } from "@/hooks/useChartPinchZoom";
import {
  CHART_MARKER_CLUSTER_PX,
  positionEventMarkers,
  type ChartEventMarker,
  type PositionedChartMarker,
} from "@/utils/chartEventMarkers";
import { markerZoomScale } from "@/utils/chartPinchZoom";
import { buildChartPlotPoints } from "@/utils/cgmChartCursor";
import Svg, {
  Circle,
  ClipPath,
  Defs,
  G,
  Line,
  LinearGradient as SvgLinearGradient,
  Path,
  Polyline,
  Rect,
  Stop,
} from "react-native-svg";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Haptics from "expo-haptics";
import { COLORS } from "@/constants/colors";
import { GLUCOSE_GRAPH_DISPLAY_MODE_STORAGE_KEY } from "@/constants/storage-keys";
import { T, glucoseTone, withAlpha, type ThemeColors, mixHex } from "@/constants/theme";
import { useThemeColors } from "@/context/ThemeContext";
import { AccentShade, ControlShade } from "@/components/Shade";
import {
  buildAxisLabelSpecs,
  chartValueToY,
  clampTargetGlucose,
  DOT_MODE_READING_RADIUS,
  DOT_MODE_READING_STROKE,
  formatGlucoseAxisLabel,
  resolveAxisLabelPositions,
  fittedDash,
  CHART_AXIS_LABEL_HEIGHT,
  chartLabelTopForValue,
} from "@/utils/cgmChartAxis";
import {
  buildCalendarDayXLabels,
  buildZoomedDayXLabels,
  calendarDayMeridiemPositions,
  calendarDayMeridiemLabelLayout,
  calendarDayNumericLabelLayout,
  zoomedDayLabelLayout,
} from "@/utils/calendarDayXAxis";
import {
  DEFAULT_GRAPH_DISPLAY_MODE,
  parseGraphDisplayMode,
  type GraphDisplayMode,
} from "@/utils/cgmChartDisplayMode";

const SCREEN_WIDTH = Dimensions.get("window").width;
/** On-graph food/insulin log-marker box — enlarged 75% for legibility (icon size scales with it). */
const EVENT_MARKER_SIZE = 23;

export const Y_MIN = 0; // mirrors CHART_Y_MIN in utils/cgmChartAxis
export const Y_MAX = 400;

export const LOW_THRESH = 70;
export const HIGH_THRESH = 180;

const Y_LABELS = [400, 300, 250, 200, 180, 100, 70, 40];

export type TimeRange = "3H" | "6H" | "12H" | "24H";
export const TIME_RANGES: TimeRange[] = ["3H", "6H", "12H", "24H"];
export const RANGE_MS: Record<TimeRange, number> = {
  "3H": 3 * 60 * 60 * 1000,
  "6H": 6 * 60 * 60 * 1000,
  "12H": 12 * 60 * 60 * 1000,
  "24H": 24 * 60 * 60 * 1000,
};

/** Dexcom-style CGM is ~5 min per point; beyond this delta we treat time as discontinuous and skip the line segment. */
const CHART_LINE_GAP_BREAK_MS = 20 * 60 * 1000;
/** When pinch-zoomed, readings this far outside the window still draw so the line reaches the edges. */
const ZOOM_DRAW_PAD_MS = 10 * 60 * 1000;

export interface CGMReading {
  glucose: number;
  timestamp: string;
}

/**
 * Shared glucose→color helper. UNCHANGED hex values: the Dose screen (`app/(tabs)/insulin.tsx`)
 * imports this for its own inline chart, so its colors must stay identical. The redesigned chart
 * below uses the clinical `glucoseTone` palette instead — this remains for external callers.
 */
export function glucoseColor(val: number, low = LOW_THRESH, high = HIGH_THRESH, urgentLow = 55): string {
  if (val < urgentLow) return COLORS.danger;
  if (val < low) return "#F97316";
  if (val <= high) return COLORS.success;
  if (val <= 300) return COLORS.warning;
  return COLORS.danger;
}

interface CGMChartProps {
  readings: CGMReading[];
  targetGlucose?: number;
  chartHeight?: number;
  paddingHorizontal?: number;
  darkBg?: string;
  timeRange?: TimeRange;
  onRangeChange?: (range: TimeRange) => void;
  urgentLowThreshold?: number;
  lowThreshold?: number;
  highThreshold?: number;
  urgentHighThreshold?: number;
  /** Fixed local calendar-day window (midnight inclusive → next midnight exclusive). */
  calendarDayWindow?: { startMs: number; endMs: number };
  /** Hide 3H/6H/12H/24H selector — defaults false when `calendarDayWindow` is set. */
  showRangeSelector?: boolean;
  /** Custom empty-state copy for the plot area. */
  emptyMessage?: string;
  /**
   * Fires when the touch-hold reading cursor engages/releases — hosts use it to lock their
   * ScrollView (scrollEnabled={!active}) so a held finger can drift vertically without scrolling.
   */
  onCursorActiveChange?: (active: boolean) => void;
  /**
   * Space on EACH side of the y-axis digits: between the plot's right border and the digits, and
   * between the digits and whatever bounds the chart (the card's edge on the glucose page, the page
   * edge on the Log page). Defaults to 8.
   */
  axisGap?: number;
  /**
   * The host's own right-hand padding. When it is larger than `axisGap`, the chart bleeds into it
   * by the difference (a negative right margin on the measured wrapper) so the digits end `axisGap`
   * from the host's bound and the plot grows by the same amount. Defaults to `axisGap` (no bleed).
   */
  hostPaddingRight?: number;
  /** Help Mode anchors — the 3H/6H/12H/24H toggle and the plot area (home page tour). */
  helpRangeRef?: (node: View | null) => void;
  helpChartRef?: (node: View | null) => void;
  /** Food/insulin log markers drawn as tiny icons on the target baseline at each log's time. */
  eventMarkers?: ChartEventMarker[];
  /** Makes log markers tappable — fired with the marker so the host can open its detail popup. */
  onEventMarkerPress?: (marker: PositionedChartMarker) => void;
  /**
   * Finger-stick (meter) checks, drawn at their own glucose value with a dashed link to the CGM
   * reading from the same moment so the gap is visible at a glance.
   */
  fingerStickMarkers?: { id: string; timestamp: string; glucose: number; cgmGlucose?: number }[];
  onFingerStickPress?: (id: string) => void;
  /**
   * Log-page only: two-finger pinch zooms into a slice of the day (the full day is the maximum
   * zoom-out) and two-finger drag pans while zoomed. Requires `calendarDayWindow`.
   */
  enablePinchZoom?: boolean;
}

type Pt = { x: number; y: number; glucose: number };

export function CGMChart({
  readings,
  targetGlucose = 120,
  chartHeight = 220,
  paddingHorizontal = 36,
  darkBg,
  timeRange: controlledRange,
  onRangeChange,
  urgentLowThreshold = 55,
  lowThreshold = LOW_THRESH,
  highThreshold = HIGH_THRESH,
  urgentHighThreshold = 250,
  calendarDayWindow,
  showRangeSelector: showRangeSelectorProp,
  emptyMessage,
  onCursorActiveChange,
  eventMarkers,
  onEventMarkerPress,
  fingerStickMarkers,
  onFingerStickPress,
  enablePinchZoom = false,
  axisGap: axisGapProp,
  hostPaddingRight,
  helpRangeRef,
  helpChartRef,
}: CGMChartProps) {
  const c = useThemeColors();
  const styles = useMemo(() => makeStyles(c), [c]);
  const isCalendarDay = calendarDayWindow != null;
  const showRangeSelector = showRangeSelectorProp ?? !isCalendarDay;
  const isControlled = controlledRange !== undefined;
  const [internalRange, setInternalRange] = useState<TimeRange>("6H");
  const [displayMode, setDisplayMode] = useState<GraphDisplayMode>(DEFAULT_GRAPH_DISPLAY_MODE);
  const timeRange = isControlled ? controlledRange : internalRange;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(GLUCOSE_GRAPH_DISPLAY_MODE_STORAGE_KEY);
        if (!cancelled) setDisplayMode(parseGraphDisplayMode(raw));
      } catch {
        // Keep the line default when storage is unavailable.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleDisplayMode = useCallback(() => {
    setDisplayMode((prev) => {
      const next: GraphDisplayMode = prev === "line" ? "dots" : "line";
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      AsyncStorage.setItem(GLUCOSE_GRAPH_DISPLAY_MODE_STORAGE_KEY, next).catch(() => {
        // Keep the in-session choice when persistence fails.
      });
      return next;
    });
  }, []);

  const H = chartHeight;
  // The label gutter grows with the user's text-size setting (capped), so large accessibility text
  // never runs into the plot's right border line — and since plotW is what's left over, the fitted
  // dash patterns below re-solve for that width too.
  const fontScale = Math.min(PixelRatio.getFontScale(), 1.3);
  /**
   * The label gutter is exactly GAP + DIGITS: the gap between the plot's right border line and the
   * numbers equals the card padding to their right (T.space.lg), so the numbers sit centered in
   * their column, and the digit box is just wide enough for a three-digit label at the (capped)
   * text scale. Everything the gutter no longer hoards goes to `plotW`, and since every x in the
   * chart derives from plotW, the plot and all its contents stretch into it proportionally. Height
   * is untouched. (It used to be a flat 40pt + a 6pt margin with a 34pt right-aligned box, which
   * left ~28pt of dead space before the digits and even overran the row by 6pt.)
   */
  const axisGap = axisGapProp ?? 8;
  // Borrow from the host's padding so the digits sit `axisGap` from its bound, not from where the
  // padding happens to stop. Applied to the MEASURED wrapper, so the borrowed width reaches plotW.
  const bleed = Math.max(0, (hostPaddingRight ?? axisGap) - axisGap);
  /**
   * The digit column is sized from the MEASURED widest label, not an estimate. An estimate was too
   * tight for "400" in SF Pro and made three-digit labels wrap onto a second line; measuring also
   * means the column follows the real text width under any accessibility text size (the labels are
   * capped at 1.3×, so the gutter can't run away). Until the first layout lands, a generous estimate
   * keeps the plot from jumping more than a few points once the true width arrives.
   */
  const [maxLabelW, setMaxLabelW] = useState<number | null>(null);
  const labelW = Math.ceil(maxLabelW ?? 24 * fontScale);
  const yAxisW = axisGap + labelW;
  // Width comes from MEASURING the actual container, not from a screen-width snapshot: the old
  // module-level Dimensions math overflowed iPad cards (portrait) — the plot ran under the y-axis
  // legend and pushed it out of view — and never tracked rotation. The screen-width formula is
  // only the pre-measurement first-frame fallback.
  const [measuredW, setMeasuredW] = useState<number | null>(null);
  const containerW = measuredW ?? SCREEN_WIDTH - paddingHorizontal * 2;
  const plotW = Math.max(60, containerW - yAxisW);
  const plotY = (glucose: number) => chartValueToY(glucose, H);
  const thresholdDash = fittedDash(plotW, 5, 6);

  /**
   * Gradient paints for the plot, in the app's lighting language (lighter at the top, deeper at
   * the bottom). Defined in CHART coordinates (`userSpaceOnUse`) on purpose: a per-shape bounding
   * box would make a flat run of readings — zero height — paint nothing at all. Lines and dots take
   * the vertical ramp of their own color; the horizontal reference lines (which have no top or
   * bottom to shade) take a left-to-right ramp instead. Non-hex colors fall back to the flat color.
   */
  const isHex = (col: string) => /^#[0-9a-fA-F]{6}$/.test(col);
  const plotPalette = Array.from(new Set([COLORS.danger, "#F97316", COLORS.success, COLORS.warning])).filter(isHex);
  const vPaint = (col: string) => (isHex(col) && plotPalette.includes(col) ? `url(#vg-${col.slice(1)})` : col);
  const linePalette = { coral: T.color.coral, emerald: T.color.emerald, violet: T.color.violet } as const;
  const hPaint = (key: keyof typeof linePalette) => (isHex(linePalette[key]) ? `url(#hg-${key})` : linePalette[key]);

  // Pinch zoom (Log page only): a set zoomWindow narrows every window-derived computation below
  // — readings, plot points, cursor, markers, x-axis — while the full day stays the zoom-out cap.
  const { zoomWindow, zoom, pinchActive, wrapperProps } = useChartPinchZoom({
    enabled: enablePinchZoom && isCalendarDay,
    day: isCalendarDay ? { startMs: calendarDayWindow.startMs, endMs: calendarDayWindow.endMs } : null,
    plotW,
  });

  const now = Date.now();
  const dayStartMs = isCalendarDay ? calendarDayWindow.startMs : 0;
  const daySpanMs = isCalendarDay ? Math.max(1, calendarDayWindow.endMs - calendarDayWindow.startMs) : 0;
  const windowStart = zoomWindow
    ? zoomWindow.startMs
    : isCalendarDay
      ? calendarDayWindow.startMs
      : now - RANGE_MS[timeRange];
  const windowMs = zoomWindow
    ? Math.max(1, zoomWindow.endMs - zoomWindow.startMs)
    : isCalendarDay
      ? daySpanMs
      : RANGE_MS[timeRange];

  const filtered = readings
    .filter((r) => {
      const t = new Date(r.timestamp).getTime();
      return t >= windowStart && t < windowStart + windowMs;
    })
    .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  // Zoomed, the line should run to the plot edges instead of stopping at the first in-window
  // reading — draw with a little off-window padding on each side; the Svg clips the overhang.
  const drawFiltered = zoomWindow
    ? readings
        .filter((r) => {
          const t = new Date(r.timestamp).getTime();
          return t >= windowStart - ZOOM_DRAW_PAD_MS && t < windowStart + windowMs + ZOOM_DRAW_PAD_MS;
        })
        .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
    : filtered;

  function handleRangePress(r: TimeRange) {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (isControlled) {
      onRangeChange?.(r);
    } else {
      setInternalRange(r);
      onRangeChange?.(r);
    }
  }

  const points: Pt[] = drawFiltered.map((r) => {
    const rawX = ((new Date(r.timestamp).getTime() - windowStart) / windowMs) * plotW;
    return {
      // Zoomed, padded points may sit just off-plot (the Svg clips them); un-zoomed keeps the clamp.
      x: zoomWindow ? rawX : Math.max(0, Math.min(plotW, rawX)),
      y: plotY(r.glucose),
      glucose: r.glucose,
    };
  });

  const cursorPoints = useMemo(
    () => buildChartPlotPoints(filtered, windowStart, windowMs, plotW, plotY),
    [filtered, windowStart, windowMs, plotW, H],
  );

  const zoomKey = zoomWindow ? `${Math.round(zoomWindow.startMs)}-${Math.round(zoomWindow.endMs)}` : "full";
  const cursorResetKey = isCalendarDay
    ? `${calendarDayWindow.startMs}-${zoomKey}-${filtered.length}`
    : `${timeRange}-${filtered.length}`;

  const { selectedPoint, cursorActive, panHandlers, touchHandlers } = useCgmChartCursorGesture({
    points: cursorPoints,
    onQuickTap: toggleDisplayMode,
    resetKey: cursorResetKey,
  });

  // Let the host page freeze its vertical scroll while the reading cursor is held or a pinch is
  // in progress — both need the fingers to stay on the chart.
  const freezeHostScroll = cursorActive || pinchActive;
  useEffect(() => {
    onCursorActiveChange?.(freezeHostScroll);
  }, [freezeHostScroll, onCursorActiveChange]);

  const gapAfterIndex: boolean[] = drawFiltered.map((r, i) => {
    if (i >= drawFiltered.length - 1) return false;
    const dt = new Date(drawFiltered[i + 1].timestamp).getTime() - new Date(r.timestamp).getTime();
    return dt > CHART_LINE_GAP_BREAK_MS;
  });

  const urgentLowLineY = plotY(urgentLowThreshold);
  const lowLineY = plotY(lowThreshold);
  const highLineY = plotY(highThreshold);
  const urgentHighLineY = plotY(urgentHighThreshold);
  const clampedTargetGlucose = clampTargetGlucose(targetGlucose, lowThreshold, highThreshold);
  const targetLineY = plotY(clampedTargetGlucose);

  /** Log markers pinned to the target baseline; near-coincident ones stack downward. Zooming in
   *  grows the icons (and the cluster threshold with them) so they stay easy targets. */
  const markerScale = markerZoomScale(zoom);
  const markerSize = EVENT_MARKER_SIZE * markerScale;
  const positionedEventMarkers = useMemo(
    () =>
      positionEventMarkers(eventMarkers ?? [], windowStart, windowMs, plotW, CHART_MARKER_CLUSTER_PX * markerScale),
    [eventMarkers, windowStart, windowMs, plotW, markerScale],
  );

  /** Clock time at a point in the window — every range, not just 3H/6H (12H/24H used to say "Nh ago"). */
  function xLabel(msFromStart: number): string {
    return new Date(windowStart + msFromStart).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  const startTime = xLabel(0);
  const midTime = xLabel(windowMs / 2);
  const calendarXLabels = useMemo(
    () =>
      isCalendarDay
        ? buildCalendarDayXLabels(dayStartMs, daySpanMs, plotW)
        : [],
    [isCalendarDay, dayStartMs, daySpanMs, plotW],
  );
  const calendarMeridiem = useMemo(
    () => (isCalendarDay ? calendarDayMeridiemPositions(plotW) : null),
    [isCalendarDay, plotW],
  );
  /** Zoomed slice ticks — each label carries its own AM/PM, replacing the full-day two-row axis. */
  const zoomedXLabels = useMemo(
    () => (zoomWindow ? buildZoomedDayXLabels(windowStart, windowMs, dayStartMs, plotW) : []),
    [zoomWindow, windowStart, windowMs, dayStartMs, plotW],
  );

  // Split into contiguous runs (gap breaks), preserving the discontinuity logic above.
  const runs: Pt[][] = [];
  {
    let cur: Pt[] = [];
    for (let i = 0; i < points.length; i++) {
      cur.push(points[i]);
      if (gapAfterIndex[i]) {
        runs.push(cur);
        cur = [];
      }
    }
    if (cur.length) runs.push(cur);
  }

  // Within a run, group adjacent segments by clinical color into joined polylines (rounded joins).
  function colorRuns(run: Pt[]): { color: string; d: string }[] {
    if (run.length < 2) return [];
    // Four-state by the ACCOUNT's thresholds: <low coral, in-range emerald, high<urgentHigh amber, >=urgentHigh coral.
    const tone = (a: Pt, b: Pt) => glucoseTone((a.glucose + b.glucose) / 2, lowThreshold, highThreshold, urgentHighThreshold);
    const out: { color: string; pts: Pt[] }[] = [];
    let cur = { color: tone(run[0], run[1]), pts: [run[0], run[1]] };
    for (let i = 1; i < run.length - 1; i++) {
      const c = tone(run[i], run[i + 1]);
      if (c === cur.color) {
        cur.pts.push(run[i + 1]);
      } else {
        out.push(cur);
        cur = { color: c, pts: [run[i], run[i + 1]] };
      }
    }
    out.push(cur);
    return out.map((r) => ({ color: r.color, d: r.pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ") }));
  }

  // Deviation band polygon: along the trend line, then back along the target line. It is drawn once per
  // threshold ZONE, clipped to that zone's horizontal strip and filled in that zone's color: green
  // between the low and high thresholds, amber between high and very-high, coral beyond either end. So
  // the fill still runs from the line back to the target, and changes color where it crosses a threshold.
  function bandPath(run: Pt[]): string | null {
    if (run.length < 2) return null;
    let d = `M ${run[0].x.toFixed(1)} ${run[0].y.toFixed(1)}`;
    for (let i = 1; i < run.length; i++) d += ` L ${run[i].x.toFixed(1)} ${run[i].y.toFixed(1)}`;
    d += ` L ${run[run.length - 1].x.toFixed(1)} ${targetLineY.toFixed(1)}`;
    d += ` L ${run[0].x.toFixed(1)} ${targetLineY.toFixed(1)} Z`;
    return d;
  }

  // Zone strips (plot Y, top → bottom) and the green strip's fade toward the target line. Gradient
  // stops are offsets over the plot height, so they must be ordered; clamp the target inside the
  // green strip for the fade even if a setting puts it outside.
  const strip = (y0: number, y1: number) => ({ y: Math.max(0, Math.min(H, y0)), h: Math.max(0, Math.min(H, y1) - Math.max(0, y0)) });
  const zoneRed1 = strip(0, urgentHighLineY);
  const zoneAmber = strip(urgentHighLineY, highLineY);
  const zoneGreen = strip(highLineY, lowLineY);
  const zoneRed2 = strip(lowLineY, H);
  const off = (y: number) => Math.max(0, Math.min(1, y / H));
  const tGreenTop = off(Math.min(highLineY, lowLineY));
  const tGreenBot = off(Math.max(highLineY, lowLineY));
  const tTarget = Math.max(tGreenTop, Math.min(tGreenBot, off(targetLineY)));
  const last = points[points.length - 1];
  const lastColor = last ? glucoseTone(last.glucose, lowThreshold, highThreshold, urgentHighThreshold) : T.color.emerald;

  const axisLabelSpecs = useMemo(
    () =>
      buildAxisLabelSpecs({
        urgentHighThreshold,
        highThreshold,
        targetGlucose,
        lowThreshold,
        axisNeutralColor: c.axis,
      }),
    [urgentHighThreshold, highThreshold, targetGlucose, lowThreshold, c.axis],
  );

  const axisLabels = useMemo(
    () => resolveAxisLabelPositions(axisLabelSpecs, H),
    [axisLabelSpecs, H],
  );

  const inView = (y: number) => y >= -0.5 && y <= H + 0.5;

  return (
    <View
      style={[styles.wrapper, bleed > 0 && { marginRight: -bleed }]}
      onLayout={(e) => {
        const w = Math.round(e.nativeEvent.layout.width);
        if (w > 0) setMeasuredW((prev) => (prev === w ? prev : w));
      }}
    >
      {showRangeSelector && (
      <View style={styles.topRow}>
        {/* Exactly as wide as the plot, so its right edge lands on the plot's right border line rather
            than running on over the axis gutter. The four tabs are flex:1 inside, so they share
            whatever width this is. */}
        <View ref={helpRangeRef} collapsable={false} style={[styles.segment, { width: plotW }]}>
          <ControlShade radius={T.radius.pill} />
          {TIME_RANGES.map((r) => {
            const active = timeRange === r;
            return (
              <Pressable
                key={r}
                style={[styles.segTab, active && styles.segTabActive]}
                onPress={() => handleRangePress(r)}
                hitSlop={6}
              >
                {active && <AccentShade color={c.chartRangeActive} radius={T.radius.pill - 4} />}
                <Text style={[styles.segText, { color: active ? c.chartRangeActiveText : c.textMuted }]}>{r}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      )}

      <View ref={helpChartRef} collapsable={false} style={[styles.chartRow, { height: H }]}>
        {/* Pinch-zoom wrapper (inert unless enablePinchZoom): claims two-finger gestures in the
            capture phase so the inner cursor/tap handlers keep single-finger behavior. */}
        <View style={{ width: plotW, height: H }} {...wrapperProps}>
        <View
          style={{ width: plotW, height: H }}
          {...panHandlers}
          {...touchHandlers}
          accessibilityRole="button"
          accessibilityLabel="Glucose graph display"
          accessibilityHint={
            displayMode === "line"
              ? "Tap to show glucose readings as individual dots. Touch and hold to inspect a reading."
              : "Tap to connect glucose readings with a line. Touch and hold to inspect a reading."
          }
        >
          <Svg width={plotW} height={H}>
            <Defs>
              {/* Zone fills. Green fades from its far edges (the low/high lines) toward the target line;
                  amber deepens from the high line up to the very-high line; coral is uniform beyond. */}
              <SvgLinearGradient id="zoneGreen" x1="0" y1="0" x2="0" y2={H} gradientUnits="userSpaceOnUse">
                <Stop offset="0" stopColor={T.color.emerald} stopOpacity={0.34} />
                <Stop offset={tGreenTop} stopColor={T.color.emerald} stopOpacity={0.34} />
                <Stop offset={tTarget} stopColor={T.color.emerald} stopOpacity={0.06} />
                <Stop offset={tGreenBot} stopColor={T.color.emerald} stopOpacity={0.34} />
                <Stop offset="1" stopColor={T.color.emerald} stopOpacity={0.34} />
              </SvgLinearGradient>
              <SvgLinearGradient id="zoneAmber" x1="0" y1="0" x2="0" y2={H} gradientUnits="userSpaceOnUse">
                <Stop offset="0" stopColor={T.color.amber} stopOpacity={0.36} />
                <Stop offset={off(urgentHighLineY)} stopColor={T.color.amber} stopOpacity={0.36} />
                <Stop offset={off(highLineY)} stopColor={T.color.amber} stopOpacity={0.26} />
                <Stop offset="1" stopColor={T.color.amber} stopOpacity={0.26} />
              </SvgLinearGradient>
              {plotPalette.map((col) => (
                <SvgLinearGradient key={`vg-${col}`} id={`vg-${col.slice(1)}`} x1="0" y1="0" x2="0" y2={H} gradientUnits="userSpaceOnUse">
                  <Stop offset="0" stopColor={mixHex(col, "#FFFFFF", 0.22)} />
                  <Stop offset="1" stopColor={mixHex(col, "#000000", 0.18)} />
                </SvgLinearGradient>
              ))}
              {(Object.keys(linePalette) as (keyof typeof linePalette)[]).filter((k) => isHex(linePalette[k])).map((k) => (
                <SvgLinearGradient key={`hg-${k}`} id={`hg-${k}`} x1="0" y1="0" x2={plotW} y2="0" gradientUnits="userSpaceOnUse">
                  <Stop offset="0" stopColor={mixHex(linePalette[k], "#FFFFFF", 0.22)} />
                  <Stop offset="1" stopColor={mixHex(linePalette[k], "#000000", 0.18)} />
                </SvgLinearGradient>
              ))}
              <ClipPath id="zoneRed1Clip"><Rect x="0" y={zoneRed1.y} width={plotW} height={zoneRed1.h} /></ClipPath>
              <ClipPath id="zoneAmberClip"><Rect x="0" y={zoneAmber.y} width={plotW} height={zoneAmber.h} /></ClipPath>
              <ClipPath id="zoneGreenClip"><Rect x="0" y={zoneGreen.y} width={plotW} height={zoneGreen.h} /></ClipPath>
              <ClipPath id="zoneRed2Clip"><Rect x="0" y={zoneRed2.y} width={plotW} height={zoneRed2.h} /></ClipPath>
            </Defs>

            {/* faint horizontal grid */}
            {Y_LABELS.map((v) => {
              const y = plotY(v);
              if (!inView(y)) return null;
              return <Line key={`g-${v}`} x1={0} y1={y} x2={plotW} y2={y} stroke={c.grid} strokeWidth={1} />;
            })}
            {/* Axis frame, same stroke as the grid: a right-hand "end" line where the horizontal lines
                stop, and a bottom border at 0 mg/dL (labeled "0" in the axis column) — together a backwards L.
                Inset by half a stroke so neither is clipped by the SVG edge. */}
            <Line x1={plotW - 0.5} y1={0} x2={plotW - 0.5} y2={H} stroke={c.grid} strokeWidth={1} />
            <Line x1={0} y1={H - 0.5} x2={plotW} y2={H - 0.5} stroke={c.grid} strokeWidth={1} />

            {/* deviation shading — the line-to-target band, drawn per threshold zone in that zone's color */}
            {(
              [
                ["zoneRed1Clip", withAlpha(T.color.coral, 0.34)],
                ["zoneAmberClip", "url(#zoneAmber)"],
                ["zoneGreenClip", "url(#zoneGreen)"],
                ["zoneRed2Clip", withAlpha(T.color.coral, 0.34)],
              ] as const
            ).map(([clip, fill]) => (
              <G key={clip} clipPath={`url(#${clip})`}>
                {runs.map((run, i) => {
                  const d = bandPath(run);
                  return d ? <Path key={`${clip}-${i}`} d={d} fill={fill} /> : null;
                })}
              </G>
            ))}

            {/* threshold references (restrained). One fitted dash pattern for all three so each starts
                and ends on a full dash; the low line matches the upper red line's weight exactly. */}
            {inView(urgentHighLineY) && (
              <Line x1={0} y1={urgentHighLineY} x2={plotW} y2={urgentHighLineY} stroke={hPaint("coral")} strokeWidth={1} strokeDasharray={thresholdDash} opacity={0.7} />
            )}
            {inView(highLineY) && (
              <Line x1={0} y1={highLineY} x2={plotW} y2={highLineY} stroke={hPaint("emerald")} strokeWidth={1} strokeDasharray={thresholdDash} opacity={0.55} />
            )}
            {inView(lowLineY) && (
              <Line x1={0} y1={lowLineY} x2={plotW} y2={lowLineY} stroke={hPaint("coral")} strokeWidth={1} strokeDasharray={thresholdDash} opacity={0.7} />
            )}
            {/* optimal midline — solid violet-blue */}
            {inView(targetLineY) && (
              <Line x1={0} y1={targetLineY} x2={plotW} y2={targetLineY} stroke={hPaint("violet")} strokeWidth={1.5} opacity={0.9} />
            )}

            {displayMode === "line" &&
              runs.map((run, ri) =>
                colorRuns(run).map((cr, ci) => (
                  <Polyline
                    key={`l-${ri}-${ci}`}
                    points={cr.d}
                    fill="none"
                    stroke={vPaint(cr.color)}
                    strokeWidth={2.75}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )),
              )}

            {displayMode === "dots" &&
              points.map((p, i) => {
                if (i === points.length - 1) return null;
                const dotColor = glucoseTone(p.glucose, lowThreshold, highThreshold, urgentHighThreshold);
                return (
                  <Circle
                    key={`d-${i}`}
                    cx={p.x}
                    cy={p.y}
                    r={DOT_MODE_READING_RADIUS}
                    fill={vPaint(dotColor)}
                    stroke={withAlpha(dotColor, 0.55)}
                    strokeWidth={DOT_MODE_READING_STROKE}
                  />
                );
              })}

            {/* single emphasized current point — hidden when zoom padding puts it off-plot */}
            {last && last.x <= plotW + 0.5 && last.x >= -0.5 && (
              <>
                <Circle cx={last.x} cy={last.y} r={9} fill={withAlpha(lastColor, 0.18)} />
                <Circle cx={last.x} cy={last.y} r={5} fill={c.pointCenter} stroke={vPaint(lastColor)} strokeWidth={2.5} />
              </>
            )}
          </Svg>

          {/* Log markers on the target baseline — legend-text sized, stacking downward, growing
              with pinch zoom. Both use the theme-muted color (needle for insulin, fork/knife for
              food) so they match the Log-page section-title icons in light and dark. When the
              host passes onEventMarkerPress, a tap opens that log's detail popup — the
              stopPropagation shields keep a marker tap from also toggling the line/dots mode. */}
          {positionedEventMarkers.map((m, i) => (
            <Pressable
              key={`evt-${i}`}
              pointerEvents={onEventMarkerPress ? "auto" : "none"}
              disabled={!onEventMarkerPress}
              onPress={onEventMarkerPress ? () => onEventMarkerPress(m) : undefined}
              onTouchStart={onEventMarkerPress ? (e) => e.stopPropagation() : undefined}
              onTouchMove={onEventMarkerPress ? (e) => e.stopPropagation() : undefined}
              onTouchEnd={onEventMarkerPress ? (e) => e.stopPropagation() : undefined}
              accessibilityRole={onEventMarkerPress ? "button" : undefined}
              accessibilityLabel={m.kind === "insulin" ? "Insulin log entry" : m.kind === "medicine" ? "Medicine given" : "Food log entry"}
              style={({ pressed }) => ({
                position: "absolute",
                left: m.x - markerSize / 2,
                top: targetLineY - markerSize / 2 + m.stackIndex * (markerSize + 1),
                width: markerSize,
                height: markerSize,
                alignItems: "center",
                justifyContent: "center",
                opacity: pressed && onEventMarkerPress ? 0.5 : 1,
              })}
            >
              <MaterialCommunityIcons
                name={m.kind === "insulin" ? "needle" : m.kind === "medicine" ? "pill" : "silverware-fork-knife"}
                size={Math.round(19 * markerScale)}
                color={m.kind === "medicine" ? COLORS.medicine : c.textMuted}
              />
            </Pressable>
          ))}

          {/* Finger sticks: a purple drop at the meter value, dashed to the Dexcom value. */}
          {(fingerStickMarkers ?? []).map((m) => {
            const t = new Date(m.timestamp).getTime();
            if (!Number.isFinite(t) || t < windowStart || t >= windowStart + windowMs) return null;
            const x = ((t - windowStart) / windowMs) * plotW;
            const y = Math.max(0, Math.min(H, plotY(m.glucose)));
            const cgmY = m.cgmGlucose != null ? Math.max(0, Math.min(H, plotY(m.cgmGlucose))) : null;
            const size = Math.round(18 * markerScale);
            return (
              <React.Fragment key={`fs-${m.id}`}>
                {cgmY != null && Math.abs(cgmY - y) > 2 && (
                  <View
                    pointerEvents="none"
                    style={{
                      position: "absolute",
                      left: x - 0.75,
                      top: Math.min(y, cgmY),
                      height: Math.abs(cgmY - y),
                      borderLeftWidth: 1.5,
                      borderStyle: "dashed",
                      borderColor: COLORS.primaryLight,
                    }}
                  />
                )}
                <Pressable
                  pointerEvents={onFingerStickPress ? "auto" : "none"}
                  disabled={!onFingerStickPress}
                  onPress={onFingerStickPress ? () => onFingerStickPress(m.id) : undefined}
                  onTouchStart={onFingerStickPress ? (e) => e.stopPropagation() : undefined}
                  onTouchMove={onFingerStickPress ? (e) => e.stopPropagation() : undefined}
                  onTouchEnd={onFingerStickPress ? (e) => e.stopPropagation() : undefined}
                  accessibilityRole={onFingerStickPress ? "button" : undefined}
                  accessibilityLabel={`Finger stick ${m.glucose}${m.cgmGlucose != null ? `, CGM ${Math.round(m.cgmGlucose)}` : ""}`}
                  hitSlop={8}
                  style={({ pressed }) => ({
                    position: "absolute",
                    left: x - size / 2,
                    top: y - size / 2,
                    width: size,
                    height: size,
                    borderRadius: size / 2,
                    backgroundColor: COLORS.primary,
                    borderWidth: 2,
                    borderColor: c.pointCenter,
                    alignItems: "center",
                    justifyContent: "center",
                    opacity: pressed && onFingerStickPress ? 0.6 : 1,
                  })}
                >
                  <MaterialCommunityIcons name="water" size={Math.round(10 * markerScale)} color="#fff" />
                </Pressable>
              </React.Fragment>
            );
          })}

          {selectedPoint && (
            <CgmChartCursorOverlay
              point={selectedPoint}
              plotW={plotW}
              plotH={H}
              lowThreshold={lowThreshold}
              highThreshold={highThreshold}
              urgentHighThreshold={urgentHighThreshold}
            />
          )}

          {filtered.length === 0 && (
            <View style={styles.emptyOverlay} pointerEvents="none">
              <Text style={styles.emptyText}>
                {emptyMessage ?? (isCalendarDay ? "No glucose readings for this day" : "No readings in this window")}
              </Text>
            </View>
          )}
        </View>
        </View>

        {/* y-axis on the right, matching the reference */}
        <View style={[styles.yAxis, { width: labelW, marginLeft: axisGap, height: H }]}>
          {/* "0" for the bottom border: centered on that line exactly like every other axis label (it
              used to be pinned flush above the line, which left the digit sitting half a label high). It
              is placed here rather than through the generic list because the list's overflow filter
              would drop a label centered this low. Its lower half hangs just below the plot, on purpose. */}
          <Text
            style={[styles.yLabel, { top: chartLabelTopForValue(0, H), color: c.axis }]}
            numberOfLines={1}
            maxFontSizeMultiplier={1.3}
          >
            0
          </Text>
          {axisLabels.map((label) => {
            if (label.top < -8 || label.top > H - 6) return null;
            return (
              <Text
                key={`${label.kind}-${label.value}`}
                // No width: the label shrinks to its own content and can never wrap; the column is
                // sized to the widest measurement instead, so the gap on the digits' left is exact.
                style={[styles.yLabel, { top: label.top, color: label.color }]}
                numberOfLines={1}
                maxFontSizeMultiplier={1.3}
                onLayout={(e) => {
                  const w = e.nativeEvent.layout.width;
                  if (w > 0) setMaxLabelW((prev) => (prev == null || w > prev ? w : prev));
                }}
              >
                {formatGlucoseAxisLabel(label.value)}
              </Text>
            );
          })}
        </View>
      </View>

      {isCalendarDay && zoomWindow ? (
        // Zoomed slice: one row of clock-time ticks (each with its own AM/PM); the empty second
        // row keeps the chart block's height stable so content below never jumps mid-pinch.
        <View style={{ width: plotW }}>
          <View style={[styles.xAxisCalendar, { width: plotW }]}>
            {zoomedXLabels.map((label) => (
              <Text
                key={`zx-${label.timeMs}`}
                style={[styles.xLabelCalendar, zoomedDayLabelLayout(label.x, plotW)]}
                numberOfLines={1}
              >
                {label.label}
              </Text>
            ))}
          </View>
          <View style={[styles.xAxisMeridiem, { width: plotW }]} />
        </View>
      ) : isCalendarDay && calendarMeridiem ? (
        <View style={{ width: plotW }}>
          <View style={[styles.xAxisCalendar, { width: plotW }]}>
            {calendarXLabels.map((label) => {
              const layout = calendarDayNumericLabelLayout(label.hour, label.x, plotW);
              return (
                <Text
                  key={`x-${label.hour}`}
                  style={[styles.xLabelCalendar, layout]}
                  numberOfLines={1}
                >
                  {label.label}
                </Text>
              );
            })}
          </View>
          <View style={[styles.xAxisMeridiem, { width: plotW }]}>
            {(["AM", "PM"] as const).map((meridiem) => {
              const centerX = meridiem === "AM" ? calendarMeridiem.amX : calendarMeridiem.pmX;
              const layout = calendarDayMeridiemLabelLayout(centerX, plotW);
              return (
                <Text
                  key={meridiem}
                  style={[styles.xLabelCalendar, layout]}
                  numberOfLines={1}
                >
                  {meridiem}
                </Text>
              );
            })}
          </View>
        </View>
      ) : !isCalendarDay ? (
        <View style={[styles.xAxis, { width: plotW }]}>
          <Text style={styles.xLabel}>{startTime}</Text>
          <Text style={styles.xLabel}>{midTime}</Text>
          <Text style={styles.xLabel}>Now</Text>
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (c: ThemeColors) => StyleSheet.create({
  wrapper: { width: "100%" },

  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  segment: {
    // Width is set inline to the plot width (see the JSX); the four tabs share it equally.
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: c.chartControlTrack,
    borderRadius: T.radius.pill,
    padding: 3,
    borderWidth: 1,
    borderColor: c.border,
  },
  segTab: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: T.radius.pill - 4,
    alignItems: "center",
  },
  // Neutral (lighter slate / white) rather than violet — see `chartRangeActive` in constants/theme.
  segTabActive: {
    backgroundColor: c.chartRangeActive,
  },
  segText: { fontSize: 12.5, fontWeight: T.font.semibold, letterSpacing: 0.2 },

  chartRow: { flexDirection: "row", alignItems: "flex-start" },

  emptyOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyText: { color: c.textMuted, fontSize: 13, fontWeight: T.font.regular },

  yAxis: { position: "relative" },
  yLabel: {
    position: "absolute",
    fontSize: 9.5,
    fontWeight: T.font.medium,
    right: 0,
    textAlign: "right",
  },

  xAxis: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 8,
    paddingHorizontal: 2,
  },
  xAxisCalendar: {
    position: "relative",
    height: 14,
    marginTop: 8,
  },
  xAxisMeridiem: {
    position: "relative",
    height: 14,
    marginTop: 4,
    marginBottom: 2,
  },
  xLabel: { fontSize: 10.5, fontWeight: T.font.regular, color: c.textMuted },
  xLabelCalendar: {
    position: "absolute",
    fontSize: 8.5,
    fontWeight: T.font.regular,
    color: c.textMuted,
    textAlign: "center",
  },
});
