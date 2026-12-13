/**
 * Residue cleanup for the full Sign Out (M10 in the security plan): the account-scoped
 * data the main teardown list never covered — the recheck timer (child's name + treatment),
 * per-code alert prefs (the access code is in the key NAME), shortcut caches, shared-photo
 * markers, and the FILES that accumulate in documentDirectory (profile photos, log/report
 * exports named after the child).
 *
 * Device-scoped preferences (theme, graph mode, what's-new, help-intro, sensor-countdown)
 * are deliberately NOT swept — they belong to the device, not the account.
 * Selection rules live in privacySweepRules.ts (pure, tested).
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { setRecheckTimer } from "./recheckTimer";
import { filesToSweep, keysToSweep } from "./privacySweepRules";

/** Best-effort by design: a failed delete must never block a sign-out. */
export async function purgeAccountResidue(): Promise<void> {
  try {
    const keys = keysToSweep(await AsyncStorage.getAllKeys());
    if (keys.length) await AsyncStorage.multiRemove(keys);
  } catch {
    /* ignore */
  }
  await setRecheckTimer(null).catch(() => {});
  try {
    const dir = FileSystem.documentDirectory;
    if (dir) {
      for (const name of filesToSweep(await FileSystem.readDirectoryAsync(dir))) {
        await FileSystem.deleteAsync(dir + name, { idempotent: true }).catch(() => {});
      }
    }
  } catch {
    /* ignore */
  }
}
