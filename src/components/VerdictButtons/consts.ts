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

/** The countdown's step: it reads in whole seconds and ticks once for each. */
export const MS_PER_SECOND = 1_000;
