/** The middle of the frame, where the centered square sits. */
export const FRAME_CENTER = { x: 0.5, y: 0.5 } as const;

/**
 * How far past a whole number of squares a frame's shape may run before the
 * sweep adds a view for the remainder, as a fraction of a square.
 */
export const SWEEP_FIT_EPSILON = 0.01;

/**
 * Weakest score that earns a second look. A full-view scan shrinks the frame to
 * the model's input, and a distant patrol car that scores well at full detail
 * can score about this in the shrunk picture. Lower means more looks, each one
 * a scan the full view does not get. On the confidence slider's grid.
 */
export const LOOK_CANDIDATE_FLOOR = 0.2;

/**
 * How many times the sighting's longer side a look's square spans, so the
 * vehicle fills about a quarter of it and stays inside if it has moved.
 */
export const LOOK_BOX_SCALE = 4;

/**
 * Least a look must enlarge the sighting to be worth a scan. Under it the full
 * view already shows the vehicle at nearly the same detail.
 */
export const MIN_LOOK_GAIN = 1.5;

/** How long a spot whose look found nothing is left alone. */
export const REJECTED_LOOK_MS = 10_000;

/**
 * How close to a rejected spot a new weak sighting must be to count as the same
 * one, as a fraction of the frame's short edge.
 */
export const REJECTED_LOOK_RADIUS = 0.08;

/**
 * Empty looks a follow survives. A distant target's score wavers around the
 * threshold, and dropping the follow on the first dip would hand the next scans
 * to views that cannot see it.
 */
export const FOLLOW_MAX_MISSES = 1;
