/** Score floor for the wider comparison, so near-misses are compared too. */
export const AUDIT_THRESHOLD = 0.05;

/** Largest score difference two paths may show on one detection and still match. */
export const SCORE_TOLERANCE = 0.01;

/** Largest box corner difference, in pixels of the model input, that still matches. */
export const CORNER_TOLERANCE_PX = 1;

/** Minimum overlap for two boxes to be treated as the same detection. */
export const PAIR_MIN_IOU = 0.5;

/** How many of each path's highest scores are compared rank by rank. */
export const TOP_SCORE_COUNT = 10;
