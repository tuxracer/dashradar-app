import { CONFIDENCE_THRESHOLD } from "@/lib/detection";
import { DEFAULT_MODEL } from "@/lib/detectionModels";
import { SCENE_FOV_DEG_DEFAULT } from "@/lib/scenePlacement";
import type { DeveloperOptions, Settings } from "./types";

/** localStorage key holding the JSON-serialized Settings. */
export const STORAGE_KEY = "settings";

/**
 * Schema version stamped on the persisted blob, so a one-time migration can tell
 * an older build's blob from this build's.
 */
export const SETTINGS_VERSION = 3;

/** The version that stopped developer options defaulting on. */
export const SETTINGS_VERSION_OPTIONS_OFF = 1;

/** The version that made the sweep the default way to scan. */
export const SETTINGS_VERSION_SWEEP_ON = 2;

/** The version that turned the second look and the 4K stream on for everyone. */
export const SETTINGS_VERSION_LOOK_ON = 3;

/** The discrete minimum-confidence steps the developer slider offers. */
export const CONFIDENCE_LEVELS = [
  0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75,
  0.8, 0.85, 0.9,
] as const;

/** The video lengths the recording screen offers, in minutes. */
export const RECORDING_MINUTES_OPTIONS = [1, 3, 5, 10] as const;

/** How much video is kept until someone picks another length. */
export const RECORDING_MINUTES_DEFAULT = 5;

/** How many saved videos the recording screen offers to keep. */
export const RECORDING_MAX_VIDEOS_OPTIONS = [2, 3, 5, 10] as const;

/** How many videos are kept until someone picks another number. */
export const RECORDING_MAX_VIDEOS_DEFAULT = 5;

/**
 * The largest collection goal that can be set. Four digits is what the bar
 * on the glass has room for.
 */
export const COLLECTION_GOAL_MAX = 9_999;

/**
 * What the developer options report while the master switch is off: nothing extra
 * on the glass, every safeguard in place, and the scan sweeping the whole frame. The confidence floor is
 * CONFIDENCE_THRESHOLD itself rather than a copy, so the state every driver runs
 * in cannot disagree with the one the detector filters at. Also the values every
 * developer option starts at, so the two switch states agree until someone taps.
 */
export const DEVELOPER_OPTIONS_OFF: DeveloperOptions = {
  showDebug: false,
  throttleInference: true,
  sceneChangeGate: true,
  viewMode: "radar",
  confidenceThreshold: CONFIDENCE_THRESHOLD,
  sceneFov: SCENE_FOV_DEG_DEFAULT,
  roundTripIndicator: false,
  scanIntervalIndicator: false,
  resolutionIndicator: false,
  showSecondLook: false,
  // On for every driver: a distant vehicle needs the look to clear the
  // threshold, and the look needs the pixels.
  fourKStream: true,
  secondLook: true,
  // On for every driver: without it the sides of the road are never read.
  sweepScan: true,
  cameraPreview: false,
  remoteVideo: false,
  rawConfidence: false,
  consoleDiagnostics: false,
  saveDetections: false,
  saveRejectedLooks: false,
  tapToSaveFrame: false,
  tapSaveUnasked: false,
  roboflowUpload: false,
  voting: false,
  collectionGoal: 0,
  collectionCount: 0,
  roboflowProject: "",
  roboflowApiKey: "",
  profileOperations: false,
};

/**
 * Settings applied on first run or when storage is unavailable. Every developer
 * option starts at its off value, so the master switch only reveals rows.
 */
export const DEFAULT_SETTINGS: Settings = {
  developerOptions: false,
  radarAudio: true,
  detectionImage: false,
  recording: false,
  recordingMinutes: RECORDING_MINUTES_DEFAULT,
  recordingMaxVideos: RECORDING_MAX_VIDEOS_DEFAULT,
  modelIds: [DEFAULT_MODEL.id],
  ...DEVELOPER_OPTIONS_OFF,
};
