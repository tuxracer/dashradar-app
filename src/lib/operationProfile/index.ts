import { isNumber, isPlainObject, isString, sortBy } from "remeda";
import { CPU_PROVIDER, MICROS_PER_MS } from "./consts";
import type { OperationProfile, OperationSite, OperationTiming } from "./types";

export * from "./consts";
export * from "./types";

/** The fields of an onnxruntime profile event this module reads. */
type ProfileEvent = {
  cat: string;
  pid: number;
  /** Start, in microseconds. GPU events run on their own clock. */
  ts: number;
  /** Duration in microseconds. */
  dur: number;
  name: string;
  args: Record<string, unknown>;
};

const isProfileEvent = (value: unknown): value is ProfileEvent =>
  isPlainObject(value) &&
  isString(value.cat) &&
  isNumber(value.pid) &&
  isNumber(value.ts) &&
  isNumber(value.dur) &&
  isString(value.name) &&
  isPlainObject(value.args);

/**
 * The profile is printed as a JSON array, one event per line, which is the
 * only shape it reaches a browser in. Parsed per line so a line something else
 * logged in between costs that line rather than the profile.
 */
const parseEvents = (lines: readonly string[]): ProfileEvent[] =>
  lines.flatMap((line) => {
    try {
      const event: unknown = JSON.parse(line.trim().replace(/,$/, ""));
      return isProfileEvent(event) ? [event] : [];
    } catch {
      return [];
    }
  });

// The WebGPU provider reports its timestamp-query results with no process id.
const isGpuEvent = (event: ProfileEvent) => event.pid === -1;

/** A GPU event is named `node&operator&program`; node names may hold an `&`. */
const gpuOperator = (event: ProfileEvent): string =>
  event.name.split("&").at(-2) ?? event.name;

const isCpuNodeEvent = (event: ProfileEvent) =>
  event.cat === "Node" &&
  event.name.endsWith("_kernel_time") &&
  event.args.provider === CPU_PROVIDER;

const total = (
  events: readonly ProfileEvent[],
  operator: (event: ProfileEvent) => string,
  site: OperationSite,
  scans: number,
): OperationTiming[] => {
  const byOp = new Map<string, { micros: number; count: number }>();
  for (const event of events) {
    const op = operator(event);
    const entry = byOp.get(op) ?? { micros: 0, count: 0 };
    byOp.set(op, {
      micros: entry.micros + event.dur,
      count: entry.count + 1,
    });
  }
  return [...byOp].map(([op, { micros, count }]) => ({
    op,
    site,
    ms: micros / MICROS_PER_MS / scans,
    count: count / scans,
  }));
};

/**
 * Turn the lines onnxruntime prints when a profiled session ends into average
 * time per operator. The session's first run is left out where it can be told
 * apart, since it compiles shaders and is not what a scan costs.
 */
export const parseOperationProfile = (
  lines: readonly string[],
): OperationProfile => {
  const events = parseEvents(lines);
  const runStarts = sortBy(
    events
      .filter((event) => event.cat === "Session" && event.name === "model_run")
      .map((event) => event.ts),
    (ts) => ts,
  );
  const runs = runStarts.length;
  const gpu = events.filter(isGpuEvent);
  const cpu = events.filter(isCpuNodeEvent);
  const hasWarmUp = runs >= 2;
  const scans = hasWarmUp ? runs - 1 : Math.max(runs, 1);
  // GPU events carry the GPU's clock, so the first run is found by position:
  // every run dispatches the same kernels in the same order.
  const perRun = gpu.length / runs;
  const dropFirstGpuRun = hasWarmUp && Number.isInteger(perRun);
  return {
    scans,
    gpuTimed: gpu.length > 0,
    operations: sortBy(
      [
        ...total(
          dropFirstGpuRun ? gpu.slice(perRun) : gpu,
          gpuOperator,
          "gpu",
          dropFirstGpuRun ? scans : Math.max(runs, 1),
        ),
        ...total(
          hasWarmUp ? cpu.filter((event) => event.ts >= runStarts[1]) : cpu,
          (event) => String(event.args.op_name),
          "cpu",
          scans,
        ),
      ],
      [(timing) => timing.ms, "desc"],
    ),
  };
};
