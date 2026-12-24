/**
 * Scans a profiled session times before reporting. Enough to average out one
 * odd frame, few enough that the per-dispatch passes profiling forces, which
 * slow every scan they cover, are over within seconds.
 */
export const PROFILE_SCANS = 5;

/** Provider name onnxruntime stamps on a node that ran on the CPU. */
export const CPU_PROVIDER = "CPUExecutionProvider";

/** Microseconds per millisecond; onnxruntime reports durations in the former. */
export const MICROS_PER_MS = 1_000;
