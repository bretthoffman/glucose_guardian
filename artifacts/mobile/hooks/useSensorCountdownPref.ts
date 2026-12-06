/**
 * Device-local display switch for the sensor countdown line on the Glucose page's CGM chip —
 * the wordless corner toggle in Dashboard → Sensor. OFF hides the line, including a lingering red
 * "Sensor ended" when a family takes a break from sensors, WITHOUT touching any sensor data: the
 * sensor record and its dates live in Convex and keep counting, so flipping back ON (even days
 * later) shows the sensor's real remaining time.
 *
 * A tiny external store keeps every mounted consumer (the chip and the Sensor panel) on one value;
 * AsyncStorage persists it across launches. Absent = shown (the default).
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useSyncExternalStore } from "react";
import { SENSOR_COUNTDOWN_HIDDEN_STORAGE_KEY } from "@/constants/storage-keys";

let hidden = false;
let loadStarted = false;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

function ensureLoaded() {
  if (loadStarted) return;
  loadStarted = true;
  AsyncStorage.getItem(SENSOR_COUNTDOWN_HIDDEN_STORAGE_KEY)
    .then((v) => {
      if (v === "1" && !hidden) {
        hidden = true;
        emit();
      }
    })
    .catch(() => {});
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  ensureLoaded();
  return () => {
    listeners.delete(cb);
  };
}

const getSnapshot = () => hidden;

/** [shown, setShown] — shown is the DISPLAY state (true = countdown visible, the default). */
export function useSensorCountdownShown(): [boolean, (shown: boolean) => void] {
  const hiddenNow = useSyncExternalStore(subscribe, getSnapshot);
  const setShown = useCallback((shown: boolean) => {
    hidden = !shown;
    emit();
    if (shown) AsyncStorage.removeItem(SENSOR_COUNTDOWN_HIDDEN_STORAGE_KEY).catch(() => {});
    else AsyncStorage.setItem(SENSOR_COUNTDOWN_HIDDEN_STORAGE_KEY, "1").catch(() => {});
  }, []);
  return [!hiddenNow, setShown];
}
