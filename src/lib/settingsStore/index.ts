import { isPlainObject } from "remeda";
import { CONFIDENCE_THRESHOLD } from "@/lib/detection";
import {
  DEFAULT_SETTINGS,
  DEVELOPER_OPTIONS_OFF,
  SETTINGS_VERSION,
  SETTINGS_VERSION_LOOK_ON,
  SETTINGS_VERSION_OPTIONS_OFF,
  SETTINGS_VERSION_SWEEP_ON,
  STORAGE_KEY,
} from "./consts";
import type {
  BooleanSettingKey,
  PersistedSettings,
  Settings,
  SettingsEntry,
  SettingsSnapshot,
  SettingsStore,
} from "./types";
import {
  isPersistedSettings,
  snapCollection,
  snapConfidence,
  snapRecordingMaxVideos,
  snapRecordingMinutes,
  snapSceneFov,
} from "./types";

export * from "./consts";
export * from "./types";

/**
 * Turns off the developer options that used to default on. A pre-version-1 blob
 * stores those as true whether or not anyone asked, so the master switch would
 * light them up on a device that never chose them. The rest are left alone,
 * since a stored value there could only have come from someone setting it.
 */
const clearLegacyDefaultOnOptions = (settings: Settings): Settings => ({
  ...settings,
  showDebug: DEVELOPER_OPTIONS_OFF.showDebug,
  roundTripIndicator: DEVELOPER_OPTIONS_OFF.roundTripIndicator,
});

/**
 * Reads a blob written when voting was a view mode and the detection and model
 * views were switches. Runs ahead of the validity check, which would reject a
 * "voting" mode and take every setting, the Roboflow key included, with it.
 */
const carryOverViews = (
  read: Record<PropertyKey, unknown>,
): Record<PropertyKey, unknown> => {
  if (read.viewMode === "voting") {
    return { ...read, viewMode: DEFAULT_SETTINGS.viewMode, voting: true };
  }
  if (read.modelView === true) {
    return { ...read, modelView: undefined, viewMode: "model" };
  }
  if (read.detectionView === true) {
    return { ...read, detectionView: undefined, viewMode: "detection" };
  }
  return read;
};

/**
 * Reads and validates settings, falling back to defaults when storage is empty,
 * corrupt, or unavailable. A valid but partial blob is merged over the defaults
 * rather than resetting everything. An older blob runs through the migration
 * above first; the write-back at store creation is what makes that happen once.
 */
export const loadSettings = (): Settings => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return DEFAULT_SETTINGS;
    }
    const read: unknown = JSON.parse(raw);
    const parsed = isPlainObject(read) ? carryOverViews(read) : read;
    if (!isPersistedSettings(parsed)) {
      return DEFAULT_SETTINGS;
    }
    const { settingsVersion, confidenceDefault, ...stored } = parsed;
    const merged = { ...DEFAULT_SETTINGS, ...stored };
    const settings: Settings = {
      ...merged,
      confidenceThreshold:
        confidenceDefault === CONFIDENCE_THRESHOLD
          ? snapConfidence(merged.confidenceThreshold)
          : CONFIDENCE_THRESHOLD,
      sceneFov: snapSceneFov(merged.sceneFov),
      recordingMinutes: snapRecordingMinutes(merged.recordingMinutes),
      recordingMaxVideos: snapRecordingMaxVideos(merged.recordingMaxVideos),
      collectionGoal: snapCollection(merged.collectionGoal),
      collectionCount: snapCollection(merged.collectionCount),
    };
    // Each migration runs for blobs older than the version that introduced
    // it, so a later one never re-runs an earlier one over choices made since.
    const version = settingsVersion ?? 0;
    const migrated =
      version < SETTINGS_VERSION_OPTIONS_OFF
        ? clearLegacyDefaultOnOptions(settings)
        : settings;
    // Stored off only because off was the default when the blob was written.
    const swept =
      version < SETTINGS_VERSION_SWEEP_ON
        ? { ...migrated, sweepScan: DEVELOPER_OPTIONS_OFF.sweepScan }
        : migrated;
    return version < SETTINGS_VERSION_LOOK_ON
      ? {
          ...swept,
          secondLook: DEVELOPER_OPTIONS_OFF.secondLook,
          fourKStream: DEVELOPER_OPTIONS_OFF.fourKStream,
        }
      : swept;
  } catch {
    return DEFAULT_SETTINGS;
  }
};

/**
 * Persists a settings blob, reporting whether the write landed. Ordinary updates
 * keep the in-memory value and move on; a commit about to reload has to know.
 */
const writeSettings = (next: PersistedSettings): boolean => {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
};

/**
 * The settings store for one page load. Loads once, writes straight back to stamp
 * the schema version (which is what makes a migration run once), then persists
 * on every change. The write-back is idempotent, so a StrictMode duplicate costs
 * nothing.
 */
export const createSettingsStore = (): SettingsStore => {
  let stored = loadSettings();
  let settingsOpen = false;
  let settingsEntry: SettingsEntry | undefined;
  const listeners = new Set<() => void>();

  const buildSnapshot = (): SettingsSnapshot => ({
    // The developer options report their DEVELOPER_OPTIONS_OFF values while
    // the master switch is off, so a tweak left enabled stops taking effect
    // the moment it goes off; the stored value underneath is untouched.
    ...(stored.developerOptions
      ? {
          showDebug: stored.showDebug,
          throttleInference: stored.throttleInference,
          sceneChangeGate: stored.sceneChangeGate,
          viewMode: stored.viewMode,
          confidenceThreshold: stored.confidenceThreshold,
          sceneFov: stored.sceneFov,
          roundTripIndicator: stored.roundTripIndicator,
          scanIntervalIndicator: stored.scanIntervalIndicator,
          resolutionIndicator: stored.resolutionIndicator,
          showSecondLook: stored.showSecondLook,
          fourKStream: stored.fourKStream,
          secondLook: stored.secondLook,
          sweepScan: stored.sweepScan,
          cameraPreview: stored.cameraPreview,
          remoteVideo: stored.remoteVideo,
          rawConfidence: stored.rawConfidence,
          consoleDiagnostics: stored.consoleDiagnostics,
          saveDetections: stored.saveDetections,
          saveRejectedLooks: stored.saveRejectedLooks,
          tapToSaveFrame: stored.tapToSaveFrame,
          tapSaveUnasked: stored.tapSaveUnasked,
          roboflowUpload: stored.roboflowUpload,
          voting: stored.voting,
          collectionGoal: stored.collectionGoal,
          collectionCount: stored.collectionCount,
          roboflowProject: stored.roboflowProject,
          roboflowApiKey: stored.roboflowApiKey,
          profileOperations: stored.profileOperations,
        }
      : DEVELOPER_OPTIONS_OFF),
    developerOptions: stored.developerOptions,
    radarAudio: stored.radarAudio,
    detectionImage: stored.detectionImage,
    recording: stored.recording,
    recordingMinutes: stored.recordingMinutes,
    recordingMaxVideos: stored.recordingMaxVideos,
    modelIds: stored.modelIds,
    settingsOpen,
    settingsEntry,
  });

  let snapshot = buildSnapshot();
  const notify = () => {
    snapshot = buildSnapshot();
    for (const listener of [...listeners]) {
      listener();
    }
  };
  const persisted = (): PersistedSettings => ({
    settingsVersion: SETTINGS_VERSION,
    confidenceDefault: CONFIDENCE_THRESHOLD,
    ...stored,
  });
  const update = (patch: Partial<Settings>) => {
    stored = { ...stored, ...patch };
    // Persist failure is tolerated for ordinary updates: the in-memory value
    // keeps working for the session even when storage refuses the write.
    writeSettings(persisted());
    notify();
  };

  writeSettings(persisted());

  return {
    getSnapshot: () => snapshot,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    toggle: (key: BooleanSettingKey) => {
      update({ [key]: !stored[key] });
    },
    setViewMode: (mode) => {
      update({ viewMode: mode });
    },
    setConfidenceThreshold: (level) => {
      update({ confidenceThreshold: snapConfidence(level) });
    },
    setSceneFov: (deg) => {
      update({ sceneFov: snapSceneFov(deg) });
    },
    setRecordingMinutes: (minutes) => {
      update({ recordingMinutes: snapRecordingMinutes(minutes) });
    },
    setRecordingMaxVideos: (count) => {
      update({ recordingMaxVideos: snapRecordingMaxVideos(count) });
    },
    setRoboflowProject: (project) => {
      update({ roboflowProject: project });
    },
    setRoboflowApiKey: (apiKey) => {
      update({ roboflowApiKey: apiKey });
    },
    setCollectionGoal: (goal) => {
      update({ collectionGoal: snapCollection(goal) });
    },
    addCollected: (frames) => {
      update({
        collectionCount: snapCollection(stored.collectionCount + frames),
      });
    },
    restartCollection: () => {
      update({ collectionCount: 0 });
    },
    commitModelIds: (ids) => {
      const wrote = writeSettings({ ...persisted(), modelIds: ids });
      if (wrote) {
        stored = { ...stored, modelIds: ids };
        notify();
      }
      return wrote;
    },
    setSettingsOpen: (open, entry) => {
      settingsOpen = open;
      settingsEntry = open ? entry : undefined;
      notify();
    },
  };
};
