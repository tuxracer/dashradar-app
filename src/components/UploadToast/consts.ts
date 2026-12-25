import type { UploadFailure } from "@/lib/roboflowUpload";

/**
 * How long the toast stays up after the last frame lands, in milliseconds.
 * Long enough to catch on a glance that arrives a beat late.
 */
export const UPLOAD_TOAST_MS = 2_500;

/**
 * What the toast reads for each way an upload can fail. The first two keep
 * the frame and try again; the rest need the settings fixed or lose the frame.
 */
export const UPLOAD_FAILURE_TEXT: Record<UploadFailure, string> = {
  offline: "QUEUED, WILL RETRY",
  busy: "QUEUED, WILL RETRY",
  unauthorized: "KEY REFUSED",
  "not-found": "NO SUCH PROJECT",
  rejected: "FRAME REFUSED",
};
