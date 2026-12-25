import type { MatchSummary } from "../compare";
import type { Summary } from "../stats";
import type { LoadedInfo } from "../worker/types";

/** One timed scan, in milliseconds. */
export type ScanTiming = {
  /** Capture to result, measured on the page: what the app calls round trip. */
  roundTripMs: number;
  captureMs: number;
  preprocessMs: number;
  inferenceMs: number;
  decodeMs: number;
};

/** Spread of each stage over one phase of one path. */
export type PhaseStats = {
  roundTrip: Summary;
  inference: Summary;
  preprocess: Summary;
  decode: Summary;
};

/** A phase run at the app's pacing rule, with what that pacing works out to. */
export type PacedStats = PhaseStats & {
  /** Round trip plus the rest the app would take after it. */
  cycle: Summary;
  /** 60 seconds over the median cycle. */
  scansPerMinute: number;
  /**
   * Median share of each cycle spent on the round trip, the figure the app's
   * pacing rule bounds: 590 ms works out to 45.9%, 300 ms to 30%.
   */
  busyShare: number;
  /** The same with model time alone on top. */
  inferenceShare: number;
};

export type Pair<T> = { baseline: T; candidate: T };

export type CandidateStatus = "ok" | "failed";

export type CandidateResult = {
  id: string;
  description: string;
  status: CandidateStatus;
  /** What went wrong and in which phase, when something did. */
  error?: string;
  info?: Omit<LoadedInfo, "classes" | "weights">;
  unpaced?: Pair<PhaseStats>;
  paced?: Pair<PacedStats>;
  match?: MatchSummary;
};

export type BenchError = { where: string; message: string };
