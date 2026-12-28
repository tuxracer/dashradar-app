import type { RecorderSnapshot } from "@/lib/driveRecorder";

/** Asked before the kept video is deleted, since nothing brings it back. */
export const ERASE_CONFIRM_MESSAGE =
  "Erase the saved video? This cannot be undone.";

/** Bytes in the unit the kept video's size is shown in. */
export const BYTES_PER_MEGABYTE = 1_000_000;

/**
 * Why recording is switched on and not happening, in a driver's words, or
 * undefined while there is nothing to explain.
 */
export const recordingProblem = ({
  status,
  failure,
}: RecorderSnapshot): string | undefined => {
  if (status === "unsupported") {
    return "This browser cannot record video.";
  }
  if (status === "failed") {
    return failure === "storage"
      ? "This phone is out of space for video."
      : "Recording stopped because of a problem.";
  }
  return undefined;
};
