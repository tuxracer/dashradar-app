/**
 * How long a second look's result stays on the glass after its scan is
 * answered, when the look is laid over another view. Long enough to read the
 * verdict at a glance; the scans that land meanwhile are not shown.
 */
export const LOOK_RESULT_HOLD_MS = 2_500;

/**
 * The least time a second look's wave stays on the glass before its result
 * replaces it. A fast device answers before the eye has found the picture, so
 * an answer that lands sooner waits out the rest.
 */
export const LOOK_WAVE_MIN_MS = 1_000;

/** What an answered look says when the model found nothing in it. */
export const NO_DETECTION_TEXT = "NO DETECTION";
