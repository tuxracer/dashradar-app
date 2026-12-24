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
