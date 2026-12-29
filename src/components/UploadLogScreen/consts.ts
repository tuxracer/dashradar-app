import type { Rating } from "@/lib/roboflowUpload";
/**
 * Tiles that get their own entrance delay. A page holds more than this, and a
 * stagger that long would still be arriving after someone had started looking.
 */
export const LOG_STAGGER_TILES = 12;

/**
 * Frames read from the log at a time. Each one is a picture the browser has to
 * decode to draw, so the sheet grows by a page on request instead of drawing
 * the whole log at once.
 */
export const LOG_PAGE_SIZE = 60;

/**
 * What the screen's toast reads for each way a rating or a deletion made here
 * can end. Roboflow answering is the only proof either one happened, so both
 * outcomes are said out loud.
 */
export const RATE_DONE_TEXT = {
  rated: "RATED",
  // A changed rating is deleted and sent again, which lands a moment later.
  requeued: "UPLOADING AGAIN",
} as const;
export const RATE_FAILED_TEXT = "NOT RATED, TRY AGAIN";
export const DRAW_DONE_TEXT = {
  rated: "BOXES SAVED",
  requeued: "UPLOADING AGAIN",
} as const;
export const DRAW_FAILED_TEXT = "NOT SAVED, TRY AGAIN";
/** Said when boxes drawn on a held frame send it for the first time. */
export const HELD_SENT_TEXT = "UPLOADING";

/** What the drawing screen asks for. Every box drawn there is a patrol vehicle. */
export const DRAW_HINT =
  "Drag a box around each patrol vehicle. Pinch to zoom, tap a box to select it.";
export const DELETED_TEXT = "DELETED";
export const DELETE_FAILED_TEXT = "NOT DELETED, TRY AGAIN";

/** The order rating buttons sit in, matching the halves of the question. */
export const RATE_ORDER: readonly Exclude<Rating, "drawn">[] = [
  "wrong",
  "correct",
  "unrated",
];

/** Each rating button's colors, matching how that rating reads in the log. */
export const RATE_BUTTON_TONE: Record<Rating, string> = {
  wrong: "border-white/40 text-white",
  correct: "border-hud-amber text-hud-amber",
  unrated: "border-white/25 text-white/60",
  drawn: "border-hud-amber text-hud-amber",
};

/** How long that toast stays up, in milliseconds. */
export const LOG_TOAST_MS = 3_000;

/** Confirmation asked before a frame is deleted from Roboflow and the log. */
export const DELETE_CONFIRM_MESSAGE =
  "Delete this frame from Roboflow and from the log?";

/** What follows the detector's score on the opened frame. */
export const CONFIDENCE_WORD = "CONFIDENCE";

/** The button that opens a frame's boxes on their own, full screen. */
export const CLOSE_UP_TEXT = "CLOSE-UP";

/** What precedes a box's size in model pixels on the close-up. */
export const MODEL_SEES_TEXT = "MODEL SEES";

/** What a frame Roboflow would not take reads as, in place of its rating. */
export const REFUSED_TEXT = "REFUSED";

/**
 * What a frame saved by hand reads as until boxes are drawn on it. It names
 * what is left to do, since nothing is sent before that.
 */
export const HELD_TEXT = "NEEDS BOXES";

/** Confirmation asked before a held frame, which only this phone has, is deleted. */
export const HELD_DELETE_CONFIRM_MESSAGE = "Delete this frame from this phone?";

/**
 * Height of the selected frame's window as a fraction of its width. The frame
 * is square and a phone on its side is not tall enough to show all of one
 * beside its details, so the window shows a band of it.
 */
export const DETAIL_FRAME_ASPECT = 0.6;

/** What is asked before the log's frames are sent to the current project. */
export const copyConfirmMessage = (count: number, project: string): string =>
  `Upload ${count} ${count === 1 ? "frame" : "frames"} from this phone to ${project}?`;

/** How a copy of the log into the current project is reported once it ends. */
export const COPY_DONE_TEXT = "UPLOADED";
export const COPY_STOPPED_TEXT = "STOPPED, TRY AGAIN";
