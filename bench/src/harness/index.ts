import { CONFIDENCE_THRESHOLD } from "@/lib/detection";
import { DEFAULT_MODEL } from "@/lib/detectionModels";
import type { LoadedModel } from "@/lib/detectionModels";
import { pacingDelay } from "@/lib/detectionEngine";
import { INPUT_SIZE } from "@/workers/detection/consts";
import { decodeDetections } from "@/workers/detection/inference";
import { BASELINE_SPEC } from "../candidates";
import { compareFrame, summarizeMatch } from "../compare";
import type { FrameComparison, PathOutput } from "../compare";
import type { Frame } from "../frames";
import type { Protocol } from "../params";
import { summarize } from "../stats";
import { spawnBenchWorker } from "../workerClient";
import type { BenchWorker } from "../workerClient";
import type { LoadedInfo, RunnerSpec, ScanReply } from "../worker/types";
import type {
  BenchError,
  CandidateResult,
  PacedStats,
  Pair,
  PhaseStats,
  ScanTiming,
} from "./types";

export * from "./types";

const MS_PER_MINUTE = 60_000;

/** Thrown to unwind a run that was stopped; carries the reason shown. */
export class BenchAborted extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "BenchAborted";
  }
}

export const isBenchAborted = (error: unknown): error is BenchAborted =>
  error instanceof BenchAborted;

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });

/** One loaded path: its worker and what decoding its outputs needs. */
type Path = {
  worker: BenchWorker;
  info: LoadedInfo;
  model: LoadedModel;
  /** Scans done so far, which picks the frame so both paths see the same ones. */
  scans: number;
};

const phaseStats = (timings: readonly ScanTiming[]): PhaseStats => ({
  roundTrip: summarize(timings.map((timing) => timing.roundTripMs)),
  inference: summarize(timings.map((timing) => timing.inferenceMs)),
  preprocess: summarize(timings.map((timing) => timing.preprocessMs)),
  decode: summarize(timings.map((timing) => timing.decodeMs)),
});

/**
 * What a set of paced scans works out to under the app's pacing rule. Each
 * scan's cycle is its round trip plus the rest `pacingDelay` gives it, which is
 * how the app spaces its own captures.
 */
export const pacedStats = (timings: readonly ScanTiming[]): PacedStats => {
  const cycles = timings.map(
    (timing) => timing.roundTripMs + pacingDelay(timing.roundTripMs).delayMs,
  );
  const cycle = summarize(cycles);
  return {
    ...phaseStats(timings),
    cycle,
    scansPerMinute: MS_PER_MINUTE / cycle.median,
    busyShare: summarize(
      timings.map((timing, index) => timing.roundTripMs / cycles[index]),
    ).median,
    inferenceShare: summarize(
      timings.map((timing, index) => timing.inferenceMs / cycles[index]),
    ).median,
  };
};

const toOutput = (reply: ScanReply, model: LoadedModel): PathOutput => ({
  // No floor, so the comparison can apply each of its own.
  all: decodeDetections(reply.dets, reply.labels, 0, model),
  dets: reply.dets,
  labels: reply.labels,
});

/** A runner's load record without the class list and download details. */
export const publicInfo = (
  info: LoadedInfo,
): Omit<LoadedInfo, "classes" | "weights"> => {
  const { classes: _classes, weights: _weights, ...rest } = info;
  void _classes;
  void _weights;
  return rest;
};

export type BenchRun = {
  modelUrl: string;
  protocol: Protocol;
  /** Longest one scan may take; the worker client's default when absent. */
  scanTimeoutMs?: number;
  frames: readonly Frame[];
  candidates: readonly RunnerSpec[];
  signal: AbortSignal;
  onProgress: (text: string) => void;
  /** Called as each candidate finishes, so a later crash loses nothing. */
  onCandidate: (result: CandidateResult, errors: BenchError[]) => void;
};

export type BenchOutcome = {
  baselineInfo?: LoadedInfo;
  /** Every time the baseline was loaded, in milliseconds. */
  baselineLoadsMs: number[];
  errors: BenchError[];
  /** Why the run stopped early, when it did. */
  aborted?: string;
};

/**
 * Run every candidate against the baseline. The baseline stays loaded in its
 * own worker for the whole run; each candidate gets a fresh worker that is
 * ended when its comparison is done, so at most two models are in memory. A
 * candidate that fails is recorded and the run moves on.
 */
export const runBenchmark = async ({
  modelUrl,
  protocol,
  scanTimeoutMs,
  frames,
  candidates,
  signal,
  onProgress,
  onCandidate,
}: BenchRun): Promise<BenchOutcome> => {
  const outcome: BenchOutcome = { baselineLoadsMs: [], errors: [] };
  let baseline: Path | undefined;
  /** The baseline's output per frame, computed once and reused per candidate. */
  const baselineOutputs = new Map<number, PathOutput>();

  const checkAbort = () => {
    if (signal.aborted) {
      throw new BenchAborted(describe(signal.reason));
    }
  };

  const loadOnce = async (spec: RunnerSpec, label: string): Promise<Path> => {
    const worker = spawnBenchWorker(scanTimeoutMs);
    try {
      const info = await worker.load(modelUrl, spec, {
        onProgress: (text) => onProgress(`${label}: ${text}`),
      });
      return {
        worker,
        info,
        model: {
          ...DEFAULT_MODEL,
          headWidth: info.headWidth,
          classes: info.classes,
        },
        scans: 0,
      };
    } catch (error) {
      await worker.close();
      throw error;
    }
  };

  /**
   * Load a path, trying a second time in a fresh worker if the first fails. A
   * session's first runs fail now and then for reasons a retry clears, and a
   * run someone waited minutes for should not lose a candidate to one. The
   * first failure is still recorded.
   */
  const loadPath = async (spec: RunnerSpec, label: string): Promise<Path> => {
    try {
      return await loadOnce(spec, label);
    } catch (error) {
      checkAbort();
      outcome.errors.push({
        where: label,
        message: `First load failed and was retried: ${describe(error)}`,
      });
      return loadOnce(spec, label);
    }
  };

  /**
   * One scan, timed from before the frame is copied to after the reply lands.
   * The copy stands in for the app's camera capture: both make the bitmap that
   * is transferred to the worker.
   */
  const scanFrame = async (
    path: Path,
    frame: Frame,
  ): Promise<{ timing: ScanTiming; reply: ScanReply }> => {
    checkAbort();
    const start = performance.now();
    const bitmap = await createImageBitmap(frame.bitmap);
    const captured = performance.now();
    const reply = await path.worker.scan(bitmap);
    const roundTripMs = performance.now() - start;
    return {
      reply,
      timing: {
        roundTripMs,
        captureMs: captured - start,
        preprocessMs: reply.preprocessMs,
        inferenceMs: reply.inferenceMs,
        decodeMs: reply.decodeMs,
      },
    };
  };

  const nextScan = async (path: Path): Promise<ScanTiming> => {
    const frame = frames[path.scans % frames.length];
    path.scans += 1;
    return (await scanFrame(path, frame)).timing;
  };

  const runCandidate = async (
    spec: RunnerSpec,
    position: string,
  ): Promise<CandidateResult> => {
    const result: CandidateResult = {
      id: spec.id,
      description: spec.description,
      status: "ok",
    };
    let phase = "loading the baseline";
    let candidate: Path | undefined;
    // Which path a failing scan belonged to, so a broken baseline is rebuilt.
    let scanning: "baseline" | "candidate" = "candidate";
    try {
      checkAbort();
      if (!baseline) {
        baseline = await loadPath(BASELINE_SPEC, "baseline");
        outcome.baselineInfo = baseline.info;
        outcome.baselineLoadsMs.push(baseline.info.loadMs);
        baselineOutputs.clear();
      }
      const base = baseline;
      checkAbort();
      phase = "loading";
      candidate = await loadPath(spec, spec.id);
      const cand = candidate;
      result.info = publicInfo(cand.info);
      base.scans = 0;
      const paths: Pair<Path> = { baseline: base, candidate: cand };
      const sides = ["baseline", "candidate"] as const;
      const timed = async (side: (typeof sides)[number]) => {
        scanning = side;
        return nextScan(paths[side]);
      };

      phase = "warming up";
      for (let scan = 0; scan < protocol.warmupScans; scan += 1) {
        onProgress(`${position} ${spec.id}: warming up`);
        await timed("baseline");
        await timed("candidate");
      }

      phase = "the back-to-back scans";
      const unpaced: Pair<ScanTiming[]> = { baseline: [], candidate: [] };
      for (let round = 0; round < protocol.unpacedRounds; round += 1) {
        // Order flips each round so a phone warming up through the run does
        // not always hand the cooler slot to the same path.
        const order = round % 2 === 0 ? sides : [...sides].reverse();
        for (const side of order) {
          for (let scan = 0; scan < protocol.unpacedBlock; scan += 1) {
            onProgress(
              `${position} ${spec.id}: back to back, round ${round + 1} of ${protocol.unpacedRounds}`,
            );
            unpaced[side].push(await timed(side));
          }
        }
      }
      if (unpaced.baseline.length > 0) {
        result.unpaced = {
          baseline: phaseStats(unpaced.baseline),
          candidate: phaseStats(unpaced.candidate),
        };
      }

      phase = "the paced scans";
      const paced: Pair<ScanTiming[]> = { baseline: [], candidate: [] };
      for (let scan = 0; scan < protocol.pacedScans; scan += 1) {
        for (const side of sides) {
          onProgress(
            `${position} ${spec.id}: at the app's pace, scan ${scan + 1} of ${protocol.pacedScans}`,
          );
          const timing = await timed(side);
          paced[side].push(timing);
          await sleep(pacingDelay(timing.roundTripMs).delayMs, signal);
        }
      }
      if (paced.baseline.length > 0) {
        result.paced = {
          baseline: pacedStats(paced.baseline),
          candidate: pacedStats(paced.candidate),
        };
      }

      phase = "comparing outputs";
      const comparisons: FrameComparison[] = [];
      const count = Math.min(frames.length, protocol.matchFrames);
      for (let slot = 0; slot < count; slot += 1) {
        // Spread evenly when there are more frames than the phase covers.
        const index = Math.floor((slot * frames.length) / count);
        onProgress(
          `${position} ${spec.id}: comparing outputs, frame ${slot + 1} of ${count}`,
        );
        let expected = baselineOutputs.get(index);
        if (!expected) {
          scanning = "baseline";
          const { reply } = await scanFrame(base, frames[index]);
          expected = toOutput(reply, base.model);
          baselineOutputs.set(index, expected);
        }
        scanning = "candidate";
        const { reply } = await scanFrame(cand, frames[index]);
        comparisons.push(
          compareFrame(expected, toOutput(reply, cand.model), {
            threshold: CONFIDENCE_THRESHOLD,
            inputSize: INPUT_SIZE,
          }),
        );
      }
      result.match = summarizeMatch(comparisons);
    } catch (error) {
      if (isBenchAborted(error)) {
        throw error;
      }
      result.status = "failed";
      result.error = `While ${phase}: ${describe(error)}`;
      outcome.errors.push({ where: spec.id, message: result.error });
      if (candidate && scanning === "baseline" && baseline) {
        // The baseline itself broke; the next candidate gets a fresh one.
        await baseline.worker.close();
        baseline = undefined;
      }
    } finally {
      await candidate?.worker.close();
    }
    return result;
  };

  try {
    for (const [index, spec] of candidates.entries()) {
      const position = `${index + 1} of ${candidates.length},`;
      onCandidate(await runCandidate(spec, position), [...outcome.errors]);
    }
  } catch (error) {
    if (!isBenchAborted(error)) {
      throw error;
    }
    outcome.aborted = error.message;
  } finally {
    // `baseline` is reassigned inside closures, which narrowing cannot follow.
    await (baseline as Path | undefined)?.worker.close();
  }
  return outcome;
};
