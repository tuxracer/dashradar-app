/** localStorage key the last results are kept under. */
export const RESULTS_STORAGE_KEY = "bench-results";

/** Ceiling on the copied JSON, so it pastes into a chat in one piece. */
export const RESULTS_MAX_CHARS = 200_000;

/** Profile rows kept when the full profile would push the JSON past the ceiling. */
export const TRIMMED_PROFILE_ROWS = 60;

/** Characters of the lab report kept when it has to be cut down. */
export const TRIMMED_LAB_CHARS = 20_000;

/** Decimal places kept on every number in the copied JSON. */
export const RESULT_DECIMALS = 4;

/** Reasons kept per failing frame; one is usually enough to see the problem. */
export const MAX_REASONS = 5;

/** The round trip the work is aiming for on the Pixel Fold, in milliseconds. */
export const TARGET_ROUND_TRIP_MS = 300;

export const RESULTS_SCHEMA = 1;
