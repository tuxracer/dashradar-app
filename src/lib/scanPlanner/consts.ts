/** The middle of the frame, where the centered square sits. */
export const FRAME_CENTER = { x: 0.5, y: 0.5 } as const;

/**
 * How far past a whole number of squares a frame's shape may run before the
 * sweep adds a view for the remainder, as a fraction of a square.
 */
export const SWEEP_FIT_EPSILON = 0.01;
