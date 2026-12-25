import type { MatchVerdict } from "../compare";
import type { BenchError, CandidateResult } from "../harness";
import type { BenchMode, Protocol } from "../params";
import type { GpuProbe, LoadedInfo, ProfileReply } from "../worker/types";

/** Before and after for one way of measuring. */
export type HeadlineFigure = {
  beforeMs: number;
  afterMs: number;
};

export type Headline = {
  /** The candidate the figures are for. */
  candidate: string;
  verdict: MatchVerdict;
  /** False when no candidate matched and the fastest is shown regardless. */
  matched: boolean;
  unpaced?: HeadlineFigure;
  paced?: HeadlineFigure & {
    beforeScansPerMinute: number;
    afterScansPerMinute: number;
    beforeBusyShare: number;
    afterBusyShare: number;
  };
};

/**
 * Everything the Copy results button hands over. Numbers and settings only:
 * no pixels, no file names, nothing read from a photo's metadata.
 */
export type BenchResults = {
  schema: number;
  build: { commit: string; builtAt: string; ortVersion: string };
  /** When the last part of these results was measured. */
  measuredAt: string;
  page: string;
  userAgent: string;
  screen: { width: number; height: number; pixelRatio: number };
  probe?: GpuProbe;
  mode?: BenchMode;
  protocol?: Protocol;
  model?: { url: string; bytes: number; fromCache: boolean };
  frames?: { synthetic: number; image: number; video: number };
  baseline?: {
    info: Omit<LoadedInfo, "classes" | "weights">;
    classes: string[];
    loadsMs: number[];
  };
  candidates: CandidateResult[];
  headline?: Headline;
  profile?: ProfileReply & { runner: string; loadMs: number };
  /** The GPU lab report, or a cut-down note when the results grew too long. */
  lab?: unknown;
  errors: BenchError[];
  aborted?: string;
};
