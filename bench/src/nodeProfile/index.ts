import { isNumber, isPlainObject, isString } from "remeda";
import { CACHE_KEY_MAX_CHARS, NODE_PROFILE_MAX_ROWS } from "./consts";
import type { NodeProfile, NodeTiming } from "./types";

export * from "./consts";
export * from "./types";

const MICROS_PER_MS = 1_000;

/** Shown for a graph node the export gave no name. */
const UNNAMED_NODE = "(unnamed)";

type GpuEvent = {
  name: string;
  dur: number;
  shapes?: string;
  cacheKey?: string;
};

type ParsedEvents = { gpu: GpuEvent[]; runs: number };

/**
 * Read the lines onnxruntime prints when a profiled session ends: a JSON
 * array, one event per line. The WebGPU provider reports its timestamp-query
 * results with process id -1; `model_run` session events count the runs.
 */
const parseEvents = (lines: readonly string[]): ParsedEvents => {
  const gpu: GpuEvent[] = [];
  let runs = 0;
  for (const line of lines) {
    let event: unknown;
    try {
      event = JSON.parse(line.trim().replace(/,$/, ""));
    } catch {
      continue;
    }
    if (!isPlainObject(event) || !isString(event.name)) {
      continue;
    }
    if (event.cat === "Session" && event.name === "model_run") {
      runs += 1;
      continue;
    }
    if (event.pid !== -1 || !isNumber(event.dur)) {
      continue;
    }
    const args = isPlainObject(event.args) ? event.args : {};
    gpu.push({
      name: event.name,
      dur: event.dur,
      shapes: isString(args.shapes) ? args.shapes.trim() : undefined,
      cacheKey: isString(args.cache_key) ? args.cache_key : undefined,
    });
  }
  return { gpu, runs };
};

/**
 * Per-node GPU time from a profiled session, slowest first. A GPU event is
 * named `node&operator&program`, and a node name may itself hold an `&`, so the
 * name is split from the right. One node can dispatch several programs; each
 * gets its own row.
 *
 * The first run compiles shaders, so it is dropped where it can be told apart:
 * GPU events carry no run marker, but every run dispatches the same programs in
 * the same order, so the first run is the first `1/runs` of them.
 */
export const parseNodeProfile = (lines: readonly string[]): NodeProfile => {
  const { gpu, runs } = parseEvents(lines);
  const perRun = runs > 0 ? gpu.length / runs : 0;
  const dropFirst = runs >= 2 && Number.isInteger(perRun);
  const timed = dropFirst ? gpu.slice(perRun) : gpu;
  const scans = dropFirst ? runs - 1 : Math.max(runs, 1);
  const rows = new Map<string, NodeTiming & { micros: number }>();
  for (const event of timed) {
    const parts = event.name.split("&");
    const program = parts.at(-1) ?? "";
    const op = parts.at(-2) ?? event.name;
    const node = parts.slice(0, -2).join("&") || UNNAMED_NODE;
    // Shapes are part of the key so unnamed nodes of one kind stay apart.
    const key = `${node}&${program}&${event.shapes ?? ""}`;
    const row = rows.get(key);
    if (row) {
      row.micros += event.dur;
      row.count += 1;
      continue;
    }
    rows.set(key, {
      node,
      op,
      program,
      ms: 0,
      micros: event.dur,
      count: 1,
      shapes: event.shapes,
      cacheKey: event.cacheKey?.slice(0, CACHE_KEY_MAX_CHARS),
    });
  }
  const all = [...rows.values()]
    .map(({ micros, count, ...row }) => ({
      ...row,
      ms: micros / MICROS_PER_MS / scans,
      count: count / scans,
    }))
    .sort((a, b) => b.ms - a.ms);
  return {
    scans,
    gpuTimed: gpu.length > 0,
    totalMs: all.reduce((sum, row) => sum + row.ms, 0),
    rowCount: all.length,
    dispatches: all.reduce((sum, row) => sum + row.count, 0),
    nodes: all.slice(0, NODE_PROFILE_MAX_ROWS),
  };
};
