/**
 * Log Medicine: record medicine given (Tylenol for a fever, a steroid, cough syrup) so a doctor who
 * sees a spike can see why. Opened from the Logs page's Add Entry menu.
 *
 * "Scan the bottle" reuses the Food page's camera: Barcode mode looks the product up in the FDA's
 * drug list (api /medicine/barcode); Label mode reads a pharmacy label from a photo
 * (/medicine/label-photo). A scan only fills in WHAT the medicine is; the family types how much was
 * given. Nothing here ever suggests an amount, and medicine never touches dose math.
 *
 * Writes go through AuthContext.logMedicine (same routing as every other log), and caregiver
 * sessions confirm first, like every other log-creating path.
 */
import React, { useMemo, useState } from "react";
import { apiFetch } from "@/utils/apiClient";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import * as ImageManipulator from "expo-image-manipulator";
import Colors, { COLORS } from "@/constants/colors";
import { DashboardSectionModal } from "@/components/DashboardSectionModal";
import FoodScanner, { type BarcodeLookupState } from "@/components/FoodScanner";
import { AccentShade } from "@/components/Shade";
import { TimeButton, TimeWheel } from "@/components/TimeWheel";
import { useAuth, type MedicineEntry } from "@/context/AuthContext";
import { useCareLogConfirm } from "@/hooks/useCareLogConfirm";
import { apiUrl } from "@/utils/api-base-url";
import { combineDayAndTime, formatTimeInputText, parseTimeInputText } from "@/utils/logTime";
import { COMMON_MEDICINES, medicineSubtitle, parseMedicineLookup, recentMedicines, type MedicineLookup } from "@/utils/medicine";
import { capFirst } from "@/utils/capitalize";

type Scanned = Extract<MedicineLookup, { found: true }>;

export default function LogMedicineModal({
  visible,
  onClose,
  selectedDay,
  colors,
  onLogged,
}: {
  visible: boolean;
  onClose: () => void;
  /** The entry logs to this day (shown locked, like Log Insulin). */
  selectedDay: Date;
  colors: (typeof Colors)["light"];
  onLogged?: () => void;
}) {
  const { logMedicine, medicineLog } = useAuth();
  const confirmLog = useCareLogConfirm();

  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [timeText, setTimeText] = useState(() => formatTimeInputText(new Date()));
  const [timeOpen, setTimeOpen] = useState(false);
  const [scanned, setScanned] = useState<Scanned | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [barcodeLookup, setBarcodeLookup] = useState<BarcodeLookupState>("idle");
  const [readingLabel, setReadingLabel] = useState(false);
  const [scanError, setScanError] = useState("");

  // Fresh form every time it opens (time prefilled with now).
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setName("");
      setAmount("");
      setReason("");
      setTimeText(formatTimeInputText(new Date()));
      setTimeOpen(false);
      setScanned(null);
      setScanError("");
      setReadingLabel(false);
    }
  }

  const recent = useMemo(() => recentMedicines(medicineLog, 3), [medicineLog]);
  const parsedTime = parseTimeInputText(timeText);
  const entryMs = parsedTime ? combineDayAndTime(selectedDay, parsedTime.hours, parsedTime.minutes).getTime() : null;
  const isFuture = entryMs != null && entryMs > Date.now() + 60_000;
  const canLog = name.trim().length > 0 && entryMs != null && !isFuture && !readingLabel;
  const dateLabel = selectedDay.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });

  const pickName = (next: string, nextAmount?: string, detail?: string) => {
    Haptics.selectionAsync().catch(() => {});
    setName(next);
    if (nextAmount !== undefined) setAmount(nextAmount);
    // A typed or tapped name is no longer the scanned bottle.
    setScanned(detail ? { found: true, source: "barcode", name: next, detail } : null);
  };

  const applyMatch = (m: Scanned) => {
    setScanned(m);
    setName(m.name);
    setScanError("");
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  };

  const lookupBarcode = async (code: string) => {
    setBarcodeLookup("looking");
    try {
      const res = await apiFetch(apiUrl("/api/medicine/barcode"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const body = await res.json().catch(() => null);
      const match = res.ok ? parseMedicineLookup(body) : ({ found: false } as const);
      if (!match.found) {
        setBarcodeLookup("notFound");
        return;
      }
      setBarcodeLookup("idle");
      setScannerOpen(false);
      applyMatch(match);
    } catch {
      setBarcodeLookup("notFound");
    }
  };

  const readLabel = async (uri: string) => {
    setScannerOpen(false);
    setReadingLabel(true);
    setScanError("");
    try {
      const img = await ImageManipulator.manipulateAsync(uri, [{ resize: { width: 1280 } }], {
        compress: 0.8,
        format: ImageManipulator.SaveFormat.JPEG,
        base64: true,
      });
      if (!img.base64) throw new Error("no image data");
      const res = await apiFetch(apiUrl("/api/medicine/label-photo"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ photoBase64: img.base64, mimeType: "image/jpeg" }),
      });
      const match = res.ok ? parseMedicineLookup(await res.json().catch(() => null)) : ({ found: false } as const);
      if (match.found) applyMatch(match);
      else setScanError("Couldn't read that label. Try a closer photo, or type the name.");
    } catch {
      setScanError("Couldn't read that label. Try a closer photo, or type the name.");
    } finally {
      setReadingLabel(false);
    }
  };

  const handleLog = () => {
    if (!canLog || entryMs == null) return;
    const timestamp = new Date(entryMs).toISOString();
    confirmLog(() => {
      logMedicine({
        timestamp,
        name: name.trim(),
        ...(scanned?.detail ? { detail: scanned.detail } : {}),
        ...(amount.trim() ? { amount: amount.trim() } : {}),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        source: scanned ? scanned.source : "typed",
        ...(scanned?.ndc ? { ndc: scanned.ndc } : {}),
      });
      onLogged?.();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      onClose();
    });
  };

  const chip = (label: string, on: boolean, onPress: () => void, key: string) => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        on
          ? { backgroundColor: COLORS.medicine + "33", borderColor: COLORS.medicine }
          : { backgroundColor: colors.backgroundTertiary, borderColor: colors.border },
        { opacity: pressed ? 0.8 : 1 },
      ]}
    >
      <Text style={[styles.chipText, { color: on ? colors.text : colors.textSecondary }]}>{label}</Text>
    </Pressable>
  );

  return (
    <DashboardSectionModal visible={visible} onClose={onClose} accessibilityLabel="Log medicine">
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={styles.titleRow}>
          <View style={[styles.titleIcon, { backgroundColor: COLORS.medicineLight }]}>
            <MaterialCommunityIcons name="pill" size={18} color={COLORS.medicine} />
          </View>
          <Text style={[styles.title, { color: colors.text }]}>Log Medicine</Text>
        </View>
        <Text style={[styles.sub, { color: colors.textSecondary }]}>
          So your doctor can see why a number went up. This never changes the insulin math.
        </Text>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Scan the bottle"
          disabled={readingLabel}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            setBarcodeLookup("idle");
            setScanError("");
            setScannerOpen(true);
          }}
          style={({ pressed }) => [styles.scanBtn, { borderColor: COLORS.medicine, backgroundColor: COLORS.medicine + "14", opacity: pressed ? 0.8 : 1 }]}
        >
          {readingLabel ? (
            <ActivityIndicator color={COLORS.medicine} />
          ) : (
            <MaterialCommunityIcons name="barcode-scan" size={20} color={COLORS.medicine} />
          )}
          <Text style={[styles.scanText, { color: colors.text }]}>{readingLabel ? "Reading the label…" : "Scan the bottle"}</Text>
        </Pressable>
        {scanError ? <Text style={[styles.error, { color: COLORS.warning, textAlign: "left" }]}>{scanError}</Text> : null}

        {scanned && (
          <View style={[styles.found, { borderColor: COLORS.success + "66", backgroundColor: COLORS.success + "14" }]}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[styles.foundKicker, { color: COLORS.success }]}>
                {scanned.source === "label" ? "READ FROM THE LABEL" : "FOUND IN THE FDA DRUG LIST"}
              </Text>
              <Text style={[styles.foundName, { color: colors.text }]}>{scanned.name}</Text>
              {scanned.detail ? <Text style={[styles.foundDetail, { color: colors.textSecondary }]}>{scanned.detail}</Text> : null}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Not it, clear the scan"
              hitSlop={8}
              onPress={() => {
                setScanned(null);
                setName("");
              }}
              style={({ pressed }) => [styles.notIt, { borderColor: colors.border, opacity: pressed ? 0.7 : 1 }]}
            >
              <Text style={[styles.notItText, { color: colors.textSecondary }]}>Not it</Text>
            </Pressable>
          </View>
        )}

        {recent.length > 0 && (
          <View style={[styles.section, { borderTopColor: colors.border, gap: 8 }]}>
            <Text style={[styles.label, { color: colors.textSecondary }]}>Recent</Text>
            <View style={styles.chips}>
              {recent.map((r, i) =>
                chip(
                  [r.name, r.amount].filter(Boolean).join(" "),
                  name === r.name && amount === (r.amount ?? ""),
                  () => pickName(r.name, r.amount ?? "", r.detail),
                  `r${i}`,
                ),
              )}
            </View>
          </View>
        )}

        <View style={[styles.section, { borderTopColor: colors.border, gap: 8 }]}>
          <Text style={[styles.label, { color: colors.textSecondary }]}>Common</Text>
          <View style={styles.chips}>
            {COMMON_MEDICINES.map((c) => chip(c, name === c, () => pickName(c), c))}
          </View>
        </View>

        <View style={[styles.section, { borderTopColor: colors.border, gap: 10 }]}>
          <TextInput
            autoCapitalize="words"
            value={name}
            onChangeText={(t) => {
              setName(capFirst(t).slice(0, 80));
              if (scanned && t !== scanned.name) setScanned(null);
            }}
            placeholder="Medicine name"
            placeholderTextColor={colors.textMuted}
            style={[styles.input, { backgroundColor: colors.backgroundTertiary, color: colors.text, borderColor: colors.border }]}
            accessibilityLabel="Medicine name"
          />
          <TextInput
            value={amount}
            onChangeText={(t) => setAmount(t.slice(0, 40))}
            placeholder="How much was given (optional), e.g. 5 mL"
            placeholderTextColor={colors.textMuted}
            style={[styles.input, { backgroundColor: colors.backgroundTertiary, color: colors.text, borderColor: colors.border }]}
            accessibilityLabel="How much was given"
          />
          <TextInput
            autoCapitalize="sentences"
            value={reason}
            onChangeText={(t) => setReason(capFirst(t).slice(0, 120))}
            placeholder="Why (optional), e.g. fever 101.2"
            placeholderTextColor={colors.textMuted}
            style={[styles.input, { backgroundColor: colors.backgroundTertiary, color: colors.text, borderColor: colors.border }]}
            accessibilityLabel="Why it was given"
          />
        </View>

        <View style={[styles.whenSection, { borderTopColor: colors.border }]}>
          <View style={styles.row}>
            <Text style={[styles.label, { color: colors.textSecondary }]}>Date</Text>
            <View style={styles.dateWrap}>
              <Feather name="calendar" size={13} color={colors.textMuted} />
              <Text style={[styles.dateValue, { color: colors.text }]}>{dateLabel}</Text>
            </View>
          </View>
          <View style={styles.row}>
            <Text style={[styles.label, { color: colors.textSecondary }]}>Time given</Text>
            <TimeButton value={timeText} open={timeOpen} onPress={() => setTimeOpen((o) => !o)} accessibilityLabel="Time the medicine was given" colors={colors} />
          </View>
          {timeOpen && <TimeWheel value={timeText} onChange={setTimeText} onDone={() => setTimeOpen(false)} colors={colors} />}
          {!parsedTime && <Text style={[styles.error, { color: COLORS.danger }]}>Enter a time like 5:38 PM or 17:38</Text>}
          {isFuture && <Text style={[styles.error, { color: COLORS.danger }]}>That time hasn’t happened yet</Text>}
        </View>

        <View style={styles.footer}>
          <Pressable
            accessibilityRole="button"
            disabled={!canLog}
            onPress={handleLog}
            style={({ pressed }) => [
              styles.submit,
              { backgroundColor: canLog ? COLORS.primary : colors.backgroundTertiary, opacity: pressed ? 0.8 : 1 },
            ]}
          >
            {canLog && <AccentShade radius={10} />}
            <Feather name="check" size={14} color={canLog ? "#fff" : colors.textMuted} />
            <Text style={[styles.submitText, { color: canLog ? "#fff" : colors.textMuted }]}>Log Medicine</Text>
          </Pressable>
        </View>
      </View>

      <FoodScanner
        visible={scannerOpen}
        lookup={barcodeLookup}
        startMode="barcode"
        photoLabel="Label"
        notFoundText="Not in the drug list. Switch to Label and take a photo"
        permissionText="Camera access is needed to scan a medicine bottle. Enable it in Settings → Glucose Guardian → Camera."
        onClose={() => setScannerOpen(false)}
        onBarcode={lookupBarcode}
        onPhoto={readLabel}
        onPermissionDenied={() => {
          setScannerOpen(false);
          setScanError("Camera access is off. Type the medicine's name instead.");
        }}
      />
    </DashboardSectionModal>
  );
}

/**
 * Tap a medicine entry (row or chart marker) to see it, with Delete for anyone allowed to change
 * logs. Deleting from a caregiver session confirms first.
 */
export function MedicineDetailModal({
  entry,
  colors,
  canEdit,
  byline,
  onClose,
}: {
  entry: MedicineEntry;
  colors: (typeof Colors)["light"];
  canEdit: boolean;
  /** "by you" / "by Mom", already resolved by the Log page. */
  byline: string;
  onClose: () => void;
}) {
  const { deleteMedicineEntry } = useAuth();
  const confirmLog = useCareLogConfirm();
  const when = new Date(entry.timestamp).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
  const confirmDelete = () => {
    Alert.alert("Delete this medicine entry?", "It’s removed for everyone in the care circle.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () =>
          confirmLog(() => {
            deleteMedicineEntry(entry.id);
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
            onClose();
          }),
      },
    ]);
  };
  const rows: { label: string; value: string }[] = [
    { label: "Given", value: [when, byline].filter(Boolean).join(" · ") },
    ...(entry.amount ? [{ label: "How much", value: entry.amount }] : []),
    ...(entry.reason ? [{ label: "Why", value: entry.reason }] : []),
    ...(entry.detail ? [{ label: "From the bottle", value: entry.detail }] : []),
  ];
  return (
    <DashboardSectionModal visible onClose={onClose} accessibilityLabel="Medicine details">
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={styles.titleRow}>
          <View style={[styles.titleIcon, { backgroundColor: COLORS.medicineLight }]}>
            <MaterialCommunityIcons name="pill" size={18} color={COLORS.medicine} />
          </View>
          <Text style={[styles.title, { color: colors.text, flex: 1 }]} numberOfLines={2}>{entry.name}</Text>
        </View>
        {!rows.length ? null : (
          <View style={[styles.section, { borderTopColor: colors.border, gap: 10 }]}>
            {rows.map((r) => (
              <View key={r.label} style={styles.detailRow}>
                <Text style={[styles.label, { color: colors.textSecondary, width: 110 }]}>{r.label}</Text>
                <Text style={[styles.detailValue, { color: colors.text }]}>{r.value}</Text>
              </View>
            ))}
          </View>
        )}
        <Text style={[styles.small, { color: colors.textMuted }]}>
          {medicineSubtitle(entry) ? "Shown to your doctor next to the glucose line. " : ""}Medicine never changes the insulin math.
        </Text>
        <View style={[styles.footer, { justifyContent: canEdit ? "space-between" : "flex-end" }]}>
          {canEdit && (
            <Pressable
              accessibilityRole="button"
              onPress={confirmDelete}
              style={({ pressed }) => [styles.deleteBtn, { borderColor: COLORS.danger + "66", opacity: pressed ? 0.7 : 1 }]}
            >
              <Feather name="trash-2" size={14} color={COLORS.danger} />
              <Text style={[styles.deleteText, { color: COLORS.danger }]}>Delete</Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            onPress={onClose}
            style={({ pressed }) => [styles.submit, { backgroundColor: COLORS.primary, opacity: pressed ? 0.8 : 1 }]}
          >
            <AccentShade radius={10} />
            <Text style={[styles.submitText, { color: "#fff" }]}>Done</Text>
          </Pressable>
        </View>
      </View>
    </DashboardSectionModal>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 12 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  titleIcon: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 18, fontWeight: "700" },
  sub: { fontSize: 12, fontWeight: "400", lineHeight: 17, marginTop: -4 },
  scanBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10,
    borderWidth: 1.5, borderStyle: "dashed", borderRadius: 12, minHeight: 48, paddingHorizontal: 14,
  },
  scanText: { fontSize: 15, fontWeight: "700" },
  found: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 12, padding: 12 },
  foundKicker: { fontSize: 10.5, fontWeight: "800", letterSpacing: 0.6 },
  foundName: { fontSize: 16, fontWeight: "700", marginTop: 2 },
  foundDetail: { fontSize: 12.5, marginTop: 2 },
  notIt: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, minHeight: 44, justifyContent: "center" },
  notItText: { fontSize: 13, fontWeight: "700" },
  section: { borderTopWidth: 1, paddingTop: 12 },
  whenSection: { borderTopWidth: 1, paddingTop: 12, gap: 10 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  label: { fontSize: 13, fontWeight: "600" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8, minHeight: 36, justifyContent: "center" },
  chipText: { fontSize: 13, fontWeight: "600" },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11, fontSize: 14.5 },
  error: { fontSize: 11.5, fontWeight: "500", textAlign: "right" },
  dateWrap: { flexDirection: "row", alignItems: "center", gap: 6 },
  dateValue: { fontSize: 14, fontWeight: "600" },
  footer: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center" },
  submit: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 22, paddingVertical: 11, borderRadius: 10, overflow: "hidden" },
  submitText: { fontSize: 14, fontWeight: "700" },
  deleteBtn: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10 },
  deleteText: { fontSize: 14, fontWeight: "700" },
  detailRow: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  detailValue: { flex: 1, fontSize: 14, fontWeight: "500", lineHeight: 19 },
  small: { fontSize: 11.5, lineHeight: 16 },
});
