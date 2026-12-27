/**
 * How far a finger has to travel sideways to turn to the next picture, in CSS
 * pixels. Under it the touch was a tap or a wobble.
 */
export const SWIPE_MIN_PX = 40;

/**
 * Images asked about at once while the review is put in order. Enough to get
 * through a few hundred in seconds without leaning on Roboflow's rate limit.
 */
export const REVIEW_MEASURE_CONCURRENCY = 4;
