import {
  clamp,
  entries,
  isArray,
  isBoolean,
  isNumber,
  isPlainObject,
  isString,
} from "remeda";
import { CONFIDENCE_THRESHOLD } from "@/lib/detection";
import {
  SCENE_FOV_DEG_DEFAULT,
  SCENE_FOV_DEG_MAX,
  SCENE_FOV_DEG_MIN,
} from "@/lib/scenePlacement";
import {
  COLLECTION_GOAL_MAX,
  CONFIDENCE_LEVELS,
  RECORDING_MAX_VIDEOS_DEFAULT,
  RECORDING_MAX_VIDEOS_OPTIONS,
  RECORDING_MINUTES_DEFAULT,
  RECORDING_MINUTES_OPTIONS,
} from "./consts";

/**
 * What the glass shows. "radar" is the alert meter and the only one outside
 * developer options. "scene" is the 3D view. "detection" is the whole feed
 * with the scanned square outlined and the model's boxes over it. "model" is
 * the picture the model was handed for the last scan, at its own resolution.
 * Neither of the last two has the meter, so neither has its beeper or card.
 */
export type ViewMode = "radar" | "scene" | "detection" | "model";

const VIEW_MODES: readonly ViewMode[] = [
  "radar",
  "scene",
  "detection",
  "model",
];

/** Validates a persisted or otherwise untrusted value as a ViewMode. */
export const isViewMode = (value: unknown): value is ViewMode => {
  return isString(value) && VIEW_MODES.includes(value as ViewMode);
};

/** A settings sub-screen something on the glass can open directly. */
export type SettingsEntry = "recording" | "remote";

/**
 * User-controlled display options for the HUD, serialized to localStorage.
 * Everything in `DeveloperOptions` below is gated: while `developerOptions` is
 * off, SettingsProvider reports those at their DEVELOPER_OPTIONS_OFF value
 * whatever is stored, so a tweak left enabled cannot alter a normal drive.
 */
export type Settings = {
  /**
   * Master switch for the developer options. Their stored values survive it, and
   * every one starts at its off value, so the switch reveals rows and no more.
   */
  developerOptions: boolean;
  showDebug: boolean;
  /**
   * Whether the meter beeps at a detection, faster and higher the stronger the
   * signal.
   */
  radarAudio: boolean;
  /**
   * Whether a detection puts a card on the glass showing the picture cut out of
   * the frame. Off turns the card off outright rather than hiding it, so no
   * image of what was detected is ever produced.
   */
  detectionImage: boolean;
  /**
   * Whether the drive is kept as a rolling video on this device. Ungated: it
   * is the one camera-to-storage path a driver switches on for themselves.
   */
  recording: boolean;
  /** Minutes one video runs, constrained to RECORDING_MINUTES_OPTIONS. */
  recordingMinutes: number;
  /** Videos kept at most, constrained to RECORDING_MAX_VIDEOS_OPTIONS. */
  recordingMaxVideos: number;
  /**
   * Which main view is on the glass. Gated, so a stored "scene" shows the radar
   * view once developer options go off, where no control could switch it back.
   */
  viewMode: ViewMode;
  /**
   * Whether the pump paces itself. Off runs inference flat-out, which is why it
   * is gated: the pacing floor is the app's thermal safeguard.
   */
  throttleInference: boolean;
  /**
   * Whether frames whose picture has not moved skip the model. Gated so the
   * gate's effect can be measured against its absence on a device; a normal
   * drive always runs it.
   */
  sceneChangeGate: boolean;
  /**
   * Which detection models the app runs, by registry id. A list so multi-model
   * selection needs no migration later. Stored unresolved, so an id this build
   * does not know degrades to the shipping model rather than invalidating the
   * blob. Ungated, or someone could save a model the app then refused to load.
   */
  modelIds: readonly string[];
  /** Minimum detection confidence, constrained to CONFIDENCE_LEVELS. */
  confidenceThreshold: number;
  /**
   * The camera's full-frame horizontal field of view in whole degrees, which
   * calibrates how far away the scene view places what it detects.
   */
  sceneFov: number;
  /**
   * Whether a status-bar pill shows the last scan's round trip, for watching
   * pacing on a phone without the debug panel covering the meter.
   */
  roundTripIndicator: boolean;
  /**
   * Whether a status-bar pill shows the time between scans, which is the round
   * trip plus the rest the pacing adds after it.
   */
  scanIntervalIndicator: boolean;
  /** Whether a status-bar pill shows the size of the frames the camera grants. */
  resolutionIndicator: boolean;
  /**
   * Whether every second look takes over the glass with the picture the model
   * is reading, whatever view is on, for as long as that look is the scan.
   */
  showSecondLook: boolean;
  /**
   * Whether the scan after a sighting is spent on a closer look at it, in
   * native camera pixels, so a distant vehicle can clear the alert threshold.
   */
  secondLook: boolean;
  /** Whether the camera is asked for a 4K frame instead of the usual size. */
  fourKStream: boolean;
  /**
   * Whether each scan steps across the frame, so the sides the centered
   * square leaves out are read too.
   */
  sweepScan: boolean;
  /**
   * Whether a small live view of the scanned region renders on the glass. Gated:
   * the app deliberately never shows the feed, and a second video surface costs
   * compositing on a thermally constrained device.
   */
  cameraPreview: boolean;
  /**
   * Whether the radar view shows the model's raw score in a corner. The
   * brackets read a remapped signal band and show no number, so this is for
   * judging the model rather than the meter.
   */
  rawConfidence: boolean;
  /**
   * Whether a paired computer is sent a video stream to scan on its own, in
   * place of one picture a scan.
   */
  remoteVideo: boolean;
  /**
   * Whether the engine mirrors its session log to the console, for tethered Web
   * Inspector sessions.
   */
  consoleDiagnostics: boolean;
  /**
   * Whether each frame a detection lands on is downloaded with its boxes, to
   * collect false positives for retraining. Gated, since it writes camera
   * frames to the device's storage without the driver having asked for video.
   */
  saveDetections: boolean;
  /**
   * Whether each second look that found nothing strong enough to alert on is
   * saved, to collect the vehicles a look missed and the lookalikes it
   * turned down. No alert saves either one.
   */
  saveRejectedLooks: boolean;
  /**
   * Whether a tap anywhere on the glass downloads the frame in view, to collect
   * what the detector should have found and did not.
   */
  tapToSaveFrame: boolean;
  /**
   * Whether a frame saved by a tap skips the Voting question and is kept for
   * its boxes to be drawn, as it is with Voting off.
   */
  tapSaveUnasked: boolean;
  /**
   * Whether saved frames go to a Roboflow project instead of the downloads
   * folder. Gated: it is the one path that sends camera frames off the device.
   */
  roboflowUpload: boolean;
  /**
   * Whether each detection is asked about, right or wrong, on a question that
   * covers the whole glass whatever view is under it. Takes frames without
   * Save detections, and asks nothing until the upload is set up.
   */
  voting: boolean;
  /**
   * How many frames holding a vehicle the developer is out to collect, shown as a
   * progress bar along the bottom of the glass. Zero is off.
   */
  collectionGoal: number;
  /**
   * Frames that reached Roboflow rated right or drawn on while a goal was set. Kept until
   * the count is restarted by hand, so a goal can be changed mid-collection.
   */
  collectionCount: number;
  /** The Roboflow project frames upload to, as "workspace/project". */
  roboflowProject: string;
  /**
   * The Roboflow API key uploads are signed with. Typed in on the device and
   * kept in its localStorage only, never part of a build.
   */
  roboflowApiKey: string;
  /**
   * Whether the worker times each kind of model operation over its first scans
   * and the debug overlay lists them. Read at launch only, since the runtime
   * has to be told before it starts.
   */
  profileOperations: boolean;
};

/**
 * The settings blob as it lives in localStorage: the settings themselves plus
 * the schema version a load-time migration keys off. The version is not a
 * setting, so it never reaches consumers.
 */
export type PersistedSettings = Settings & {
  settingsVersion: number;
  /**
   * The default threshold in force when `confidenceThreshold` was stored. A
   * blob whose value differs from this build's default has its threshold
   * reset, since a number picked against the old default says nothing about
   * the new one.
   */
  confidenceDefault: number;
};

/**
 * The development-only settings, the ones gated behind the developerOptions
 * master switch.
 */
export type DeveloperOptions = Pick<
  Settings,
  | "showDebug"
  | "throttleInference"
  | "sceneChangeGate"
  | "viewMode"
  | "confidenceThreshold"
  | "sceneFov"
  | "roundTripIndicator"
  | "scanIntervalIndicator"
  | "resolutionIndicator"
  | "showSecondLook"
  | "fourKStream"
  | "secondLook"
  | "sweepScan"
  | "cameraPreview"
  | "rawConfidence"
  | "remoteVideo"
  | "consoleDiagnostics"
  | "saveDetections"
  | "saveRejectedLooks"
  | "tapToSaveFrame"
  | "tapSaveUnasked"
  | "roboflowUpload"
  | "voting"
  | "collectionGoal"
  | "collectionCount"
  | "roboflowProject"
  | "roboflowApiKey"
  | "profileOperations"
>;

/**
 * The boolean settings a single toggle action can flip, derived from the
 * Settings shape so a new boolean row needs no store change.
 */
export type BooleanSettingKey = {
  [K in keyof Settings]: Settings[K] extends boolean ? K : never;
}[keyof Settings];

/**
 * What the store publishes: the driver-facing values as stored, the developer
 * options at their *effective* (already-gated) values so consumers never
 * repeat the gate, and the ephemeral panel state. Replaced wholesale on
 * change (the useSyncExternalStore contract).
 */
export type SettingsSnapshot = DeveloperOptions & {
  developerOptions: boolean;
  radarAudio: boolean;
  detectionImage: boolean;
  recording: boolean;
  recordingMinutes: number;
  recordingMaxVideos: number;
  modelIds: readonly string[];
  /** Whether the full-screen settings panel is open. Ephemeral, not persisted. */
  settingsOpen: boolean;
  /**
   * The screen the panel was opened straight onto, if it was not opened on
   * its own rows. Backing out of that screen closes the panel. Ephemeral.
   */
  settingsEntry?: SettingsEntry;
};

/**
 * The settings state machine, framework-free: one stored Settings object,
 * persisted on every change, published as an effective snapshot. Toggles and
 * setters write the stored value underneath the gate, so turning developer
 * options off and on restores tweaks rather than resetting them.
 */
export type SettingsStore = {
  getSnapshot: () => SettingsSnapshot;
  /** Register for snapshot changes; returns the unsubscribe. */
  subscribe: (onChange: () => void) => () => void;
  toggle: (key: BooleanSettingKey) => void;
  /** Sets the main view (radar brackets or 3D scene). */
  setViewMode: (mode: ViewMode) => void;
  /** Sets the minimum-confidence level, snapping to the nearest allowed step. */
  setConfidenceThreshold: (level: number) => void;
  /** Sets the scene field of view in degrees, snapped to the allowed range. */
  setSceneFov: (deg: number) => void;
  /** Sets the video length in minutes, snapping to the nearest one offered. */
  setRecordingMinutes: (minutes: number) => void;
  /** Sets how many videos are kept, snapping to the nearest number offered. */
  setRecordingMaxVideos: (count: number) => void;
  setRoboflowProject: (project: string) => void;
  setRoboflowApiKey: (apiKey: string) => void;
  /** Sets the collection goal, snapped to a whole number in range. Zero is off. */
  setCollectionGoal: (goal: number) => void;
  /** Adds frames that landed rated right or drawn on to the collection count. */
  addCollected: (frames: number) => void;
  /** Starts the collection count over from zero. */
  restartCollection: () => void;
  /**
   * Writes a model selection straight to localStorage and reports whether it
   * landed. Synchronous because the caller reloads on the next line: a false
   * return means storage refused, so it must not.
   */
  commitModelIds: (ids: readonly string[]) => boolean;
  /** Open or close the full-screen settings panel (ephemeral state). */
  setSettingsOpen: (open: boolean, entry?: SettingsEntry) => void;
};

/** Validates a persisted value as the stored list of model ids. */
const isModelIds = (value: unknown): value is readonly string[] =>
  isArray(value) && value.every(isString);

/**
 * How each field of the persisted blob is checked. The mapped type is the point:
 * a new setting with no entry here is a compile error rather than a field that
 * reaches app state unvalidated.
 */
const FIELD_VALIDATORS: {
  [K in keyof PersistedSettings]: (
    value: unknown,
  ) => value is PersistedSettings[K];
} = {
  settingsVersion: isNumber,
  confidenceDefault: isNumber,
  developerOptions: isBoolean,
  showDebug: isBoolean,
  radarAudio: isBoolean,
  detectionImage: isBoolean,
  recording: isBoolean,
  recordingMinutes: isNumber,
  recordingMaxVideos: isNumber,
  viewMode: isViewMode,
  throttleInference: isBoolean,
  sceneChangeGate: isBoolean,
  confidenceThreshold: isNumber,
  sceneFov: isNumber,
  modelIds: isModelIds,
  roundTripIndicator: isBoolean,
  scanIntervalIndicator: isBoolean,
  resolutionIndicator: isBoolean,
  showSecondLook: isBoolean,
  fourKStream: isBoolean,
  secondLook: isBoolean,
  sweepScan: isBoolean,
  cameraPreview: isBoolean,
  rawConfidence: isBoolean,
  remoteVideo: isBoolean,
  consoleDiagnostics: isBoolean,
  saveDetections: isBoolean,
  saveRejectedLooks: isBoolean,
  tapToSaveFrame: isBoolean,
  tapSaveUnasked: isBoolean,
  roboflowUpload: isBoolean,
  voting: isBoolean,
  collectionGoal: isNumber,
  collectionCount: isNumber,
  roboflowProject: isString,
  roboflowApiKey: isString,
  profileOperations: isBoolean,
};

/**
 * Validates a value parsed from localStorage. Fields are optional-but-typed, so a
 * blob from another build still validates and loadSettings fills the gaps; a
 * field present with the wrong type rejects the whole blob back to defaults.
 */
export const isPersistedSettings = (
  value: unknown,
): value is Partial<PersistedSettings> =>
  isPlainObject(value) &&
  entries(FIELD_VALIDATORS).every(
    ([key, isValid]) => value[key] === undefined || isValid(value[key]),
  );

/**
 * Snaps to the nearest allowed confidence step. A non-finite input resolves to
 * the production floor, so a corrupt stored value lands on the setting a normal
 * drive runs at rather than the loosest or strictest step there is.
 */
export const snapConfidence = (value: number): number => {
  if (!Number.isFinite(value)) {
    return CONFIDENCE_THRESHOLD;
  }
  return CONFIDENCE_LEVELS.reduce((best, level) =>
    Math.abs(level - value) < Math.abs(best - value) ? level : best,
  );
};

/**
 * Snaps to a whole degree inside the scene FoV range. A non-finite input
 * resolves to the default, so a corrupt stored value lands on the lens a normal
 * drive assumes rather than an arbitrary end of the range.
 */
export const snapSceneFov = (value: number): number => {
  if (!Number.isFinite(value)) {
    return SCENE_FOV_DEG_DEFAULT;
  }
  return clamp(Math.round(value), {
    min: SCENE_FOV_DEG_MIN,
    max: SCENE_FOV_DEG_MAX,
  });
};

/**
 * Snaps a collection goal or count to a whole number from zero up. A
 * non-finite input resolves to zero: it would be stored as null, which
 * rejects the whole settings blob on the next load.
 */
export const snapCollection = (value: number): number =>
  Number.isFinite(value)
    ? clamp(Math.round(value), { min: 0, max: COLLECTION_GOAL_MAX })
    : 0;

const snapToOption = (
  value: number,
  options: readonly number[],
  fallback: number,
): number =>
  Number.isFinite(value)
    ? options.reduce(
        (best, option) =>
          Math.abs(option - value) < Math.abs(best - value) ? option : best,
        fallback,
      )
    : fallback;

/**
 * Snaps to the nearest video length on offer. A non-finite input resolves to
 * the default, so a corrupt stored value cannot ask for an unbounded recording.
 */
export const snapRecordingMinutes = (value: number): number =>
  snapToOption(value, RECORDING_MINUTES_OPTIONS, RECORDING_MINUTES_DEFAULT);

/**
 * Snaps to the nearest number of kept videos on offer, for the same reason:
 * a corrupt stored value must not ask to keep video without limit.
 */
export const snapRecordingMaxVideos = (value: number): number =>
  snapToOption(
    value,
    RECORDING_MAX_VIDEOS_OPTIONS,
    RECORDING_MAX_VIDEOS_DEFAULT,
  );
