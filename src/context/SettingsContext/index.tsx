import {
  createContext,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";
import { createSettingsStore } from "@/lib/settingsStore";
import type { SettingsContextValue } from "./types";

export * from "./consts";
export * from "./types";

const SettingsContext = createContext<SettingsContextValue | undefined>(
  undefined,
);

/** Hook to access settings and controls from SettingsProvider. */
export const useSettings = (): SettingsContextValue => {
  const value = useContext(SettingsContext);
  if (!value) {
    throw new Error("useSettings must be used within a SettingsProvider");
  }
  return value;
};

type SettingsProviderProps = {
  children: ReactNode;
};

/**
 * Thin React adapter over the settings store (src/lib/settingsStore), which
 * owns loading, migrations, persistence, and the developer-options gating.
 * This provider mirrors the store's snapshots into React and binds the named
 * actions the screens call.
 */
export const SettingsProvider = ({ children }: SettingsProviderProps) => {
  const [store] = useState(createSettingsStore);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);

  const value = useMemo<SettingsContextValue>(
    () => ({
      ...snapshot,
      toggleDeveloperOptions: () => store.toggle("developerOptions"),
      toggleShowDebug: () => store.toggle("showDebug"),
      toggleRadarAudio: () => store.toggle("radarAudio"),
      toggleDetectionImage: () => store.toggle("detectionImage"),
      toggleRecording: () => store.toggle("recording"),
      setRecordingMinutes: store.setRecordingMinutes,
      setRecordingMaxVideos: store.setRecordingMaxVideos,
      toggleThrottleInference: () => store.toggle("throttleInference"),
      toggleSceneChangeGate: () => store.toggle("sceneChangeGate"),
      setViewMode: (mode) => store.setViewMode(mode),
      commitModelIds: store.commitModelIds,
      setConfidenceThreshold: store.setConfidenceThreshold,
      setSceneFov: (deg) => store.setSceneFov(deg),
      toggleRoundTripIndicator: () => store.toggle("roundTripIndicator"),
      toggleScanIntervalIndicator: () => store.toggle("scanIntervalIndicator"),
      toggleResolutionIndicator: () => store.toggle("resolutionIndicator"),
      toggleShowSecondLook: () => store.toggle("showSecondLook"),
      toggleFourKStream: () => store.toggle("fourKStream"),
      toggleSecondLook: () => store.toggle("secondLook"),
      toggleSweepScan: () => store.toggle("sweepScan"),
      toggleConsoleDiagnostics: () => store.toggle("consoleDiagnostics"),
      toggleSaveDetections: () => store.toggle("saveDetections"),
      toggleSaveRejectedLooks: () => store.toggle("saveRejectedLooks"),
      toggleTapToSaveFrame: () => store.toggle("tapToSaveFrame"),
      toggleTapSaveUnasked: () => store.toggle("tapSaveUnasked"),
      toggleRoboflowUpload: () => store.toggle("roboflowUpload"),
      toggleVoting: () => store.toggle("voting"),
      setRoboflowProject: store.setRoboflowProject,
      setRoboflowApiKey: store.setRoboflowApiKey,
      setCollectionGoal: store.setCollectionGoal,
      addCollected: store.addCollected,
      restartCollection: store.restartCollection,
      toggleProfileOperations: () => store.toggle("profileOperations"),
      toggleCameraPreview: () => store.toggle("cameraPreview"),
      toggleRawConfidence: () => store.toggle("rawConfidence"),
      toggleRemoteVideo: () => store.toggle("remoteVideo"),
      openSettings: () => store.setSettingsOpen(true),
      openRecording: () => store.setSettingsOpen(true, "recording"),
      openRemote: () => store.setSettingsOpen(true, "remote"),
      closeSettings: () => store.setSettingsOpen(false),
    }),
    [snapshot, store],
  );

  return (
    <SettingsContext.Provider value={value}>
      {children}
    </SettingsContext.Provider>
  );
};
