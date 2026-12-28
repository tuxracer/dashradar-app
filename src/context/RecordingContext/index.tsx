import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";
import { useSettings } from "@/context/SettingsContext";
import { createDriveRecorder } from "@/lib/driveRecorder";
import type { DriveRecorder, RecorderSnapshot } from "@/lib/driveRecorder";
import { createIndexedDbRecordingStore } from "@/lib/recordingStore";
import {
  RECORDING_MAX_VIDEOS_DEFAULT,
  RECORDING_MINUTES_DEFAULT,
} from "@/lib/settingsStore";

/** What useRecording() exposes: the recorder's snapshot plus its actions. */
export type RecordingContextValue = RecorderSnapshot & {
  /** Hands over the camera stream to record, or undefined when it is gone. */
  attachStream: DriveRecorder["setStream"];
  listKept: DriveRecorder["list"];
  readKept: DriveRecorder["read"];
  saveKept: DriveRecorder["save"];
  eraseKept: DriveRecorder["erase"];
};

const RecordingContext = createContext<RecordingContextValue | undefined>(
  undefined,
);

/** The recording state, or undefined outside a RecordingProvider. */
export const useRecording = (): RecordingContextValue | undefined =>
  useContext(RecordingContext);

type RecordingProviderProps = {
  children: ReactNode;
  /** Test seam: defaults to a recorder over the IndexedDB store. */
  createRecorder?: () => DriveRecorder;
};

const createDefaultRecorder = () =>
  createDriveRecorder({
    store: createIndexedDbRecordingStore(),
    minutes: RECORDING_MINUTES_DEFAULT,
    maxVideos: RECORDING_MAX_VIDEOS_DEFAULT,
  });

/**
 * Thin React adapter over the drive recorder: mirrors its snapshot and pushes
 * in the recording settings. The recorder is switched off rather than
 * destroyed on unmount, so a StrictMode remount gets a working one back.
 */
export const RecordingProvider = ({
  children,
  createRecorder = createDefaultRecorder,
}: RecordingProviderProps) => {
  const { recording, recordingMinutes, recordingMaxVideos } = useSettings();
  const [recorder] = useState(createRecorder);
  const snapshot = useSyncExternalStore(
    recorder.subscribe,
    recorder.getSnapshot,
  );

  useEffect(() => {
    recorder.setMinutes(recordingMinutes);
  }, [recorder, recordingMinutes]);

  useEffect(() => {
    recorder.setMaxVideos(recordingMaxVideos);
  }, [recorder, recordingMaxVideos]);

  useEffect(() => {
    recorder.setEnabled(recording);
    return () => {
      recorder.setEnabled(false);
    };
  }, [recorder, recording]);

  const value = useMemo(
    () => ({
      ...snapshot,
      attachStream: recorder.setStream,
      listKept: recorder.list,
      readKept: recorder.read,
      saveKept: recorder.save,
      eraseKept: recorder.erase,
    }),
    [snapshot, recorder],
  );
  return (
    <RecordingContext.Provider value={value}>
      {children}
    </RecordingContext.Provider>
  );
};
