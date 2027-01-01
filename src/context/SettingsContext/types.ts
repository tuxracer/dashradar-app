import type { SettingsSnapshot, ViewMode } from "@/lib/settingsStore";

/**
 * The settings domain types live with the store (src/lib/settingsStore);
 * these re-exports keep the context module the one import consumers need.
 */
export type {
  DeveloperOptions,
  PersistedSettings,
  Settings,
  SettingsSnapshot,
  ViewMode,
} from "@/lib/settingsStore";
export {
  isPersistedSettings,
  isViewMode,
  snapCollection,
  snapConfidence,
  snapRecordingMaxVideos,
  snapRecordingMinutes,
  snapSceneFov,
} from "@/lib/settingsStore";

/**
 * Value exposed via useSettings(): the store's published snapshot (developer
 * options already gated to their effective values) plus the named actions the
 * screens call.
 */
export type SettingsContextValue = SettingsSnapshot & {
  toggleDeveloperOptions: () => void;
  toggleShowDebug: () => void;
  toggleRadarAudio: () => void;
  toggleDetectionImage: () => void;
  toggleRecording: () => void;
  /** Sets the video length in minutes, snapping to the nearest one offered. */
  setRecordingMinutes: (minutes: number) => void;
  /** Sets how many videos are kept, snapping to the nearest number offered. */
  setRecordingMaxVideos: (count: number) => void;
  toggleThrottleInference: () => void;
  toggleSceneChangeGate: () => void;
  /** Sets the main view (radar brackets or 3D scene). */
  setViewMode: (mode: ViewMode) => void;
  /**
   * Writes a model selection straight to localStorage and reports whether the
   * write landed. Deliberately synchronous: the caller reloads the page
   * immediately afterwards to apply the change. A false return means storage
   * refused the write (private mode, quota), so the caller must not reload.
   */
  commitModelIds: (ids: readonly string[]) => boolean;
  /** Sets the minimum-confidence level, snapping to the nearest allowed step. */
  setConfidenceThreshold: (level: number) => void;
  /** Sets the scene field of view in degrees, snapped to the allowed range. */
  setSceneFov: (deg: number) => void;
  toggleRoundTripIndicator: () => void;
  toggleScanIntervalIndicator: () => void;
  toggleResolutionIndicator: () => void;
  toggleShowSecondLook: () => void;
  toggleFourKStream: () => void;
  toggleSecondLook: () => void;
  toggleSweepScan: () => void;
  toggleConsoleDiagnostics: () => void;
  toggleSaveDetections: () => void;
  toggleSaveRejectedLooks: () => void;
  toggleTapToSaveFrame: () => void;
  toggleTapSaveUnasked: () => void;
  toggleRoboflowUpload: () => void;
  toggleVoting: () => void;
  setRoboflowProject: (project: string) => void;
  setRoboflowApiKey: (apiKey: string) => void;
  /** Sets how many frames holding a vehicle are being collected. Zero is off. */
  setCollectionGoal: (goal: number) => void;
  /** Adds frames that landed rated right or drawn on to the collection count. */
  addCollected: (frames: number) => void;
  /** Starts the collection count over from zero. */
  restartCollection: () => void;
  toggleProfileOperations: () => void;
  toggleCameraPreview: () => void;
  toggleRawConfidence: () => void;
  toggleRemoteVideo: () => void;
  openSettings: () => void;
  /** Opens the panel straight onto the recording screen. */
  openRecording: () => void;
  /** Open settings straight onto the remote scanning screen. */
  openRemote: () => void;
  closeSettings: () => void;
};
