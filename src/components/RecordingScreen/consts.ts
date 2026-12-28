import type { RecorderSnapshot } from "@/lib/driveRecorder";

/** Asked before the kept video is deleted, since nothing brings it back. */
export const ERASE_CONFIRM_MESSAGE =
  "Erase all saved video? This cannot be undone.";

/**
 * Gap between one clip row's entrance and the next, matching the developer
 * screen's list.
 */
export const CLIP_ENTER_STAGGER_MS = 45;

/**
 * Where a download went, said out loud because the browser only says it in a
 * notification that is easy to miss from the driver's seat.
 */
export const savedNotice = (count: number): string =>
  count === 1
    ? "Video saved to your Downloads folder."
    : `${count} videos saved to your Downloads folder.`;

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
