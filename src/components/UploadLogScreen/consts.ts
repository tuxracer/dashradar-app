/**
 * Rows that get their own entrance delay. The log can hold a thousand, and a
 * stagger that long would still be arriving after someone had started reading.
 */
export const LOG_STAGGER_ROWS = 12;

/** What a frame Roboflow would not take reads as, in place of its rating. */
export const REFUSED_TEXT = "REFUSED";
