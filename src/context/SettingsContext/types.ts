import type { SettingsSnapshot, ViewMode, ZoomMode } from "@/lib/settingsStore";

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
  ZoomMode,
} from "@/lib/settingsStore";
export {
  isPersistedSettings,
  isViewMode,
  isZoomMode,
  snapConfidence,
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
  toggleThrottleInference: () => void;
  toggleSceneChangeGate: () => void;
  /** Sets the zoom mode. */
  setZoomMode: (mode: ZoomMode) => void;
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
  toggleZoomIndicator: () => void;
  toggleRoundTripIndicator: () => void;
  toggleScanIntervalIndicator: () => void;
  toggleResolutionIndicator: () => void;
  toggleSweepScan: () => void;
  toggleConsoleDiagnostics: () => void;
  toggleSaveDetections: () => void;
  toggleTapToSaveFrame: () => void;
  toggleRoboflowUpload: () => void;
  setRoboflowProject: (project: string) => void;
  setRoboflowApiKey: (apiKey: string) => void;
  toggleProfileOperations: () => void;
  toggleCameraPreview: () => void;
  toggleDetectionView: () => void;
  toggleRawConfidence: () => void;
  openSettings: () => void;
  closeSettings: () => void;
};
