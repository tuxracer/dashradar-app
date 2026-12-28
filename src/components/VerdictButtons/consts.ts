/**
 * How long the chosen thumb stays lit after a tap, in milliseconds, so the
 * answer can be read back before the buttons leave.
 */
export const VERDICT_CONFIRM_MS = 700;

/**
 * Most pixels along a side of the picture between the halves. It is drawn a
 * few centimeters across, so more would only hold memory.
 */
export const VERDICT_PICTURE_MAX_SIDE_PX = 512;

/** What the small button under the picture reads, which sends nothing. */
export const CANCEL_WORD = "CANCEL";

/**
 * What the right half reads for a frame with nothing detected in it. It keeps
 * the frame on the phone for its boxes to be drawn, and sends nothing.
 */
export const SAVE_WORD = "SAVE";
