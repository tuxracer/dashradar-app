import type { RecorderSnapshot } from "@/lib/driveRecorder";

/** Where the host page remembers its recording switch, so a reload keeps it. */
export const HOST_RECORDING_STORAGE_KEY = "host-recording";

/** Minutes one clip of the phone's video runs. */
export const HOST_RECORDING_MINUTES = 5;

/**
 * Clips a host keeps, the one in progress included. More than a phone keeps,
 * since a computer has the disk for it: about two hours of driving.
 */
export const HOST_RECORDING_MAX_VIDEOS = 24;

/**
 * The bitrate a host records at. Above what the phone's stream arrives at, so
 * encoding it a second time costs little of what survived the first.
 */
export const HOST_RECORDING_BITS_PER_SECOND = 4_000_000;

/** How often the list of clips is read again while one is being written. */
export const HOST_CLIPS_REFRESH_MS = 15_000;

/** Asked before a host's kept video is deleted, since nothing brings it back. */
export const HOST_ERASE_CONFIRM_MESSAGE =
  "Erase all video saved from the phone? This cannot be undone.";

/** What the recording switch is doing, as the one line under its label. */
export const hostRecordingLine = (
  on: boolean,
  { status, failure }: RecorderSnapshot,
): string => {
  if (!on) {
    return "Keeps the video the phone sends on this computer.";
  }
  if (status === "recording") {
    return "Recording the phone's video.";
  }
  if (status === "unsupported") {
    return "This browser cannot record video.";
  }
  if (status === "failed") {
    return failure === "storage"
      ? "This computer is out of space for video."
      : "Recording stopped because of a problem.";
  }
  return "Starts when the phone sends video, which needs its VIDEO mode.";
};
