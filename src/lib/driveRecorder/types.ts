import type { RecordedSegment, RecordingStore } from "@/lib/recordingStore";

/**
 * Where the recorder stands. "waiting" is switched on with no live camera to
 * record, "unsupported" is a browser with no usable video encoder, and
 * "failed" is a recorder or a disk that refused, which holds until the switch
 * or the camera changes.
 */
export type RecorderStatus =
  | "off"
  | "waiting"
  | "recording"
  | "unsupported"
  | "failed";

/** What stopped a recording: the device's storage, or the encoder itself. */
export type RecordingFailure = "storage" | "recorder";

/** Replaced wholesale on change (the useSyncExternalStore contract). */
export type RecorderSnapshot = {
  status: RecorderStatus;
  /** Set only while the status is "failed". */
  failure?: RecordingFailure;
};

/** The part of MediaRecorder the engine drives, which is what a test fakes. */
export type RecorderLike = Pick<
  MediaRecorder,
  | "state"
  | "start"
  | "stop"
  | "onstart"
  | "ondataavailable"
  | "onstop"
  | "onerror"
>;

export type DriveRecorderOptions = {
  store: RecordingStore;
  /** Minutes one clip runs until setMinutes says otherwise. */
  minutes: number;
  /** Clips kept at most until setMaxVideos says otherwise. */
  maxVideos: number;
  /** The video bitrate asked of the encoder, where the default does not suit. */
  bitsPerSecond?: number;
  /** Test seam: defaults to a real MediaRecorder. */
  createRecorder?: (
    stream: MediaStream,
    options: MediaRecorderOptions,
  ) => RecorderLike;
  /** Test seam: defaults to MediaRecorder.isTypeSupported. */
  isTypeSupported?: (mimeType: string) => boolean;
  /** Test seam: defaults to Date.now. */
  now?: () => number;
  /** Test seam: defaults to a real browser download. */
  download?: (blob: Blob, name: string) => void;
};

/**
 * The dashcam recorder, framework-free. Whether it records is derived from its
 * inputs (a live camera stream and the switch), never commanded.
 */
export type DriveRecorder = {
  getSnapshot: () => RecorderSnapshot;
  /** Register for snapshot changes; returns the unsubscribe. */
  subscribe: (onChange: () => void) => () => void;
  /** The camera stream to record, or undefined while there is none. */
  setStream: (stream: MediaStream | undefined) => void;
  setEnabled: (enabled: boolean) => void;
  /** Applies from the next clip, so a change never cuts the one in progress. */
  setMinutes: (minutes: number) => void;
  /** Applies when the next clip starts, which is when older ones are deleted. */
  setMaxVideos: (maxVideos: number) => void;
  /** The clips kept on the device, oldest first. */
  list: () => Promise<RecordedSegment[]>;
  /** One kept clip's video, for playing it, or undefined once it is gone. */
  read: (id: number) => Promise<Blob | undefined>;
  /**
   * Downloads the kept clips, or only the one named, each stamped as recorded
   * by this app, resolving to how many files went to the browser's downloads.
   */
  save: (id?: number) => Promise<number>;
  /**
   * Deletes the kept clips, or only the one named. A recording in progress
   * starts a fresh clip when its own is among them.
   */
  erase: (id?: number) => Promise<void>;
  destroy: () => void;
};
