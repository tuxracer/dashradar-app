import type { RawDetection } from "@/types";

/** What one path produced for one frame. */
export type PathOutput = {
  /** Every query decoded with no score floor, in the model's slot order. */
  all: readonly RawDetection[];
  /** Raw `dets` output: four box values per query. */
  dets: Float32Array;
  /** Raw `labels` output: one logit per query and class slot. */
  labels: Float32Array;
};

/** Two sets of detections paired by overlap. */
export type SetComparison = {
  countA: number;
  countB: number;
  matched: number;
  unmatchedA: number;
  unmatchedB: number;
  /** Largest score difference across matched pairs; 0 with none. */
  maxScoreDiff: number;
  /** Largest corner difference across matched pairs, in input pixels. */
  maxCornerPx: number;
};

export type FrameComparison = {
  /** Detections at the threshold the app runs at. */
  app: SetComparison;
  /** The same at the low audit threshold. */
  audit: SetComparison;
  /**
   * Slot-by-slot differences. Information only: a top-k inside the graph can
   * reorder queries whose scores are nearly tied, which moves slots without
   * changing a single detection.
   */
  raw: { detsMaxAbs: number; scoresMaxAbs: number };
  /** Each path's highest scores, descending, and their largest rank-wise gap. */
  top: { a: number[]; b: number[]; maxDiff: number };
  /** Whether this frame passes the match rule. */
  ok: boolean;
  /** Why it failed, in plain words; empty when it passed. */
  reasons: string[];
  /** How far past tolerance the worst detection was; over 1 fails. */
  severity: number;
};

export type MatchVerdict = "MATCH" | "MISMATCH";

/** The comparison of two paths across every frame. */
export type MatchSummary = {
  verdict: MatchVerdict;
  frames: number;
  failedFrames: number;
  /**
   * How many detections at the app threshold were compared. Zero means the
   * verdict rests on frames with nothing in them, which proves little.
   */
  detectionsCompared: number;
  maxScoreDiff: number;
  maxCornerPx: number;
  maxTopScoreDiff: number;
  /** Index of the frame furthest from matching, and its numbers. */
  worstFrame: number;
  worst: FrameComparison | undefined;
};
