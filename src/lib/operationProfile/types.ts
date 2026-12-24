import { isArray, isBoolean, isNumber, isPlainObject, isString } from "remeda";

/** Where an operation ran, which decides what its time means. */
export type OperationSite = "gpu" | "cpu";

const OPERATION_SITES: readonly OperationSite[] = ["gpu", "cpu"];

/** One kind of model operation, totalled across every node of that kind. */
export type OperationTiming = {
  /** The ONNX operator, such as Conv or GridSample. */
  op: string;
  /**
   * "gpu" times are GPU execution measured by timestamp queries. "cpu" marks a
   * node the GPU provider could not take; its time is wall clock and includes
   * waiting for the tensors it reads to come back from the GPU.
   */
  site: OperationSite;
  /** Average milliseconds per scan. */
  ms: number;
  /** How many times it ran per scan. */
  count: number;
};

/** Per-operation timing for the running model, slowest first. */
export type OperationProfile = {
  /** Scans averaged over. */
  scans: number;
  /**
   * Whether the device timed its GPU work. False where timestamp queries are
   * unavailable, leaving only the nodes that ran on the CPU.
   */
  gpuTimed: boolean;
  operations: OperationTiming[];
};

const isOperationTiming = (value: unknown): value is OperationTiming =>
  isPlainObject(value) &&
  isString(value.op) &&
  isString(value.site) &&
  OPERATION_SITES.includes(value.site as OperationSite) &&
  isNumber(value.ms) &&
  isNumber(value.count);

export const isOperationProfile = (value: unknown): value is OperationProfile =>
  isPlainObject(value) &&
  isNumber(value.scans) &&
  isBoolean(value.gpuTimed) &&
  isArray(value.operations) &&
  value.operations.every(isOperationTiming);
