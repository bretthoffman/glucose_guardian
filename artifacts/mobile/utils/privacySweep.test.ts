import { describe, expect, it } from "vitest";
import { filesToSweep, keysToSweep } from "./privacySweepRules";

describe("privacySweep selection", () => {
  it("sweeps account residue keys and leaves device preferences alone", () => {
    const keys = [
      "@gluco_guardian_alert_prefs_code_ABC123",
      "@gluco_guardian_shortcuts:u:user1|c:",
      "@gg_shared_photo_pending_user1",
      "@gg_shared_photo_shared_user1",
      "@gluco_guardian_recheck_timer",
      // device-scoped — must survive
      "@gluco_guardian_theme",
      "@gluco_guardian_sensor_countdown_hidden",
      "@gluco_guardian_whats_new_seen",
      "@gluco_guardian_alert_prefs", // the account key is handled by the main teardown list, not the sweep
    ];
    expect(keysToSweep(keys).sort()).toEqual(
      [
        "@gluco_guardian_alert_prefs_code_ABC123",
        "@gluco_guardian_shortcuts:u:user1|c:",
        "@gg_shared_photo_pending_user1",
        "@gg_shared_photo_shared_user1",
        "@gluco_guardian_recheck_timer",
      ].sort(),
    );
  });

  it("deletes accumulated photos and exports, never other files", () => {
    const names = [
      "profile_photo_user1_1700000000000.jpg",
      "profile_photo_local_1700000000001.png",
      "gg_logs_2026-12-01.txt",
      "gg_report_Emma_2026-12-01.pdf",
      "RCTAsyncLocalStorage_V1", // storage backend dir — must survive
      "some_other_app_file.dat",
    ];
    expect(filesToSweep(names)).toEqual([
      "profile_photo_user1_1700000000000.jpg",
      "profile_photo_local_1700000000001.png",
      "gg_logs_2026-12-01.txt",
      "gg_report_Emma_2026-12-01.pdf",
    ]);
  });
});
