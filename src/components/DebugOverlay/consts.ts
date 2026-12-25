/**
 * How often the panel re-reads the debug snapshot. Paced in wall time rather than
 * per frame: the readout is for eyeballing numbers, and scans land about a second
 * apart, so a per-frame poll would be wake-ups spent on nothing.
 */
export const READOUT_INTERVAL_MS = 120;

/**
 * Most operations the profile panel lists. A model has dozens of kinds and the
 * tail is noise; the panel exists to show which few carry the time.
 */
export const OPERATION_ROWS_MAX = 10;

/** Name of the inference runtime, shown beside the version the worker reports. */
export const RUNTIME_NAME = "onnxruntime-web";

/**
 * Most class labels the model panel spells out before falling back to a bare
 * count, so a general-purpose checkpoint's 80 names do not fill the screen.
 */
export const CLASS_LABELS_MAX = 4;

/** The overlay's type size when everything fits, in CSS pixels. */
export const FONT_SIZE_MAX_PX = 11;

/**
 * The smallest the overlay's type shrinks to. Below this the numbers stop being
 * readable on a phone, so past it the panels overflow rather than shrink.
 */
export const FONT_SIZE_MIN_PX = 5;

/** How much the type drops per fitting attempt. */
export const FONT_SIZE_STEP_PX = 0.5;
