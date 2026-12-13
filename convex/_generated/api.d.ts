/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as apiQuota from "../apiQuota.js";
import type * as assistantChat from "../assistantChat.js";
import type * as auth from "../auth.js";
import type * as careCircle from "../careCircle.js";
import type * as careLogs from "../careLogs.js";
import type * as careMessages from "../careMessages.js";
import type * as carePlan from "../carePlan.js";
import type * as carePlanLogic from "../carePlanLogic.js";
import type * as careSchedule from "../careSchedule.js";
import type * as caregiverAccounts from "../caregiverAccounts.js";
import type * as cgm_config from "../cgm/config.js";
import type * as cgm_core from "../cgm/core.js";
import type * as cgm_credentialReset from "../cgm/credentialReset.js";
import type * as cgm_diagnostics from "../cgm/diagnostics.js";
import type * as cgm_providers from "../cgm/providers.js";
import type * as cgmDiagnostics from "../cgmDiagnostics.js";
import type * as cgmIngest from "../cgmIngest.js";
import type * as clerkMigration from "../clerkMigration.js";
import type * as credentialBackfill from "../credentialBackfill.js";
import type * as credentialCrypto from "../credentialCrypto.js";
import type * as crons from "../crons.js";
import type * as doctor from "../doctor.js";
import type * as doctorAccounts from "../doctorAccounts.js";
import type * as doctorAlerts from "../doctorAlerts.js";
import type * as doctorAuth_config from "../doctorAuth/config.js";
import type * as doctorAuth_internal from "../doctorAuth/internal.js";
import type * as doctorAuth_licenses from "../doctorAuth/licenses.js";
import type * as doctorAuth_passwordNode from "../doctorAuth/passwordNode.js";
import type * as doctorAuth_secret from "../doctorAuth/secret.js";
import type * as doctorAuthActions from "../doctorAuthActions.js";
import type * as doseSettings from "../doseSettings.js";
import type * as email from "../email.js";
import type * as guardianPin_config from "../guardianPin/config.js";
import type * as guardianPin_hashNode from "../guardianPin/hashNode.js";
import type * as guardianPin_internal from "../guardianPin/internal.js";
import type * as guardianPin_validate from "../guardianPin/validate.js";
import type * as handoff from "../handoff.js";
import type * as identity from "../identity.js";
import type * as labResults from "../labResults.js";
import type * as mealHigh from "../mealHigh.js";
import type * as mealHighLogic from "../mealHighLogic.js";
import type * as patientCgm from "../patientCgm.js";
import type * as patientCgmSync from "../patientCgmSync.js";
import type * as patientDexcomSecrets from "../patientDexcomSecrets.js";
import type * as patientGlucose from "../patientGlucose.js";
import type * as patientGuardianPin from "../patientGuardianPin.js";
import type * as patientGuardianPinActions from "../patientGuardianPinActions.js";
import type * as patientLibreSecrets from "../patientLibreSecrets.js";
import type * as patientProfile from "../patientProfile.js";
import type * as portalTrial from "../portalTrial.js";
import type * as predictionMatch from "../predictionMatch.js";
import type * as predictionReferences from "../predictionReferences.js";
import type * as profilePhoto from "../profilePhoto.js";
import type * as push from "../push.js";
import type * as pushLogic from "../pushLogic.js";
import type * as schoolRecap from "../schoolRecap.js";
import type * as secretCompare from "../secretCompare.js";
import type * as securityStatus from "../securityStatus.js";
import type * as sensor from "../sensor.js";
import type * as sensorLogic from "../sensorLogic.js";
import type * as shareCodes from "../shareCodes.js";
import type * as shortcuts from "../shortcuts.js";
import type * as testing from "../testing.js";
import type * as throttle from "../throttle.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  apiQuota: typeof apiQuota;
  assistantChat: typeof assistantChat;
  auth: typeof auth;
  careCircle: typeof careCircle;
  careLogs: typeof careLogs;
  careMessages: typeof careMessages;
  carePlan: typeof carePlan;
  carePlanLogic: typeof carePlanLogic;
  careSchedule: typeof careSchedule;
  caregiverAccounts: typeof caregiverAccounts;
  "cgm/config": typeof cgm_config;
  "cgm/core": typeof cgm_core;
  "cgm/credentialReset": typeof cgm_credentialReset;
  "cgm/diagnostics": typeof cgm_diagnostics;
  "cgm/providers": typeof cgm_providers;
  cgmDiagnostics: typeof cgmDiagnostics;
  cgmIngest: typeof cgmIngest;
  clerkMigration: typeof clerkMigration;
  credentialBackfill: typeof credentialBackfill;
  credentialCrypto: typeof credentialCrypto;
  crons: typeof crons;
  doctor: typeof doctor;
  doctorAccounts: typeof doctorAccounts;
  doctorAlerts: typeof doctorAlerts;
  "doctorAuth/config": typeof doctorAuth_config;
  "doctorAuth/internal": typeof doctorAuth_internal;
  "doctorAuth/licenses": typeof doctorAuth_licenses;
  "doctorAuth/passwordNode": typeof doctorAuth_passwordNode;
  "doctorAuth/secret": typeof doctorAuth_secret;
  doctorAuthActions: typeof doctorAuthActions;
  doseSettings: typeof doseSettings;
  email: typeof email;
  "guardianPin/config": typeof guardianPin_config;
  "guardianPin/hashNode": typeof guardianPin_hashNode;
  "guardianPin/internal": typeof guardianPin_internal;
  "guardianPin/validate": typeof guardianPin_validate;
  handoff: typeof handoff;
  identity: typeof identity;
  labResults: typeof labResults;
  mealHigh: typeof mealHigh;
  mealHighLogic: typeof mealHighLogic;
  patientCgm: typeof patientCgm;
  patientCgmSync: typeof patientCgmSync;
  patientDexcomSecrets: typeof patientDexcomSecrets;
  patientGlucose: typeof patientGlucose;
  patientGuardianPin: typeof patientGuardianPin;
  patientGuardianPinActions: typeof patientGuardianPinActions;
  patientLibreSecrets: typeof patientLibreSecrets;
  patientProfile: typeof patientProfile;
  portalTrial: typeof portalTrial;
  predictionMatch: typeof predictionMatch;
  predictionReferences: typeof predictionReferences;
  profilePhoto: typeof profilePhoto;
  push: typeof push;
  pushLogic: typeof pushLogic;
  schoolRecap: typeof schoolRecap;
  secretCompare: typeof secretCompare;
  securityStatus: typeof securityStatus;
  sensor: typeof sensor;
  sensorLogic: typeof sensorLogic;
  shareCodes: typeof shareCodes;
  shortcuts: typeof shortcuts;
  testing: typeof testing;
  throttle: typeof throttle;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
