import { CloudUpload, PenLine, ThumbsDown, ThumbsUp } from "lucide-react";
import type { Rating, UploadFailure } from "@/lib/roboflowUpload";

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

/**
 * The word for how an uploaded frame was labeled, matching the words on the
 * two halves of the verdict question.
 */
export const RATING_TEXT: Record<Rating, string> = {
  correct: "RIGHT",
  wrong: "WRONG",
  unrated: "NO RATING",
  drawn: "DRAWN",
};

/** The order ratings are listed in when one toast covers several. */
export const RATINGS: readonly Rating[] = [
  "correct",
  "wrong",
  "unrated",
  "drawn",
];

/** The mark for each rating, shared with the upload log so they read alike. */
export const RATING_ICON: Record<Rating, typeof ThumbsUp> = {
  correct: ThumbsUp,
  wrong: ThumbsDown,
  unrated: CloudUpload,
  drawn: PenLine,
};
