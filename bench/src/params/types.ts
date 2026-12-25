export type BenchMode = "quick" | "full";

/** How many scans each phase of a comparison runs. */
export type Protocol = {
  /** Scans per path thrown away before anything is timed. */
  warmupScans: number;
  /** Back-to-back rounds; each round is one block per path. */
  unpacedRounds: number;
  /** Scans in one back-to-back block. */
  unpacedBlock: number;
  /** Scans per path at the app's real pacing. */
  pacedScans: number;
  /** Most frames the output comparison covers. */
  matchFrames: number;
  /** Seconds between the frames taken from a video. */
  videoEverySec: number;
};

/** Everything the page reads from its address. */
export type BenchParams = {
  modelUrl: string;
  /** True when `?model=` replaced the app's shipping weights. */
  modelOverridden: boolean;
  /** Run without shader-f16; for testing this page on a machine that lacks it. */
  waiveShaderF16: boolean;
  mode: BenchMode;
  /** Per-phase scan counts given in the address, overriding the mode's. */
  overrides: Partial<Protocol>;
  /** Parsed `?custom=`, the settings for the ort-custom candidate. */
  custom?: Record<string, unknown>;
  /** Parsed `?engine=`, options for the purpose-built engine. */
  engineOptions?: Record<string, unknown>;
  /** Add the candidate whose outputs are corrupted on purpose. */
  perturb: boolean;
  /** Candidate ids to run, replacing the default selection. */
  only?: string[];
  /** Which runner the per-node profile times. */
  profileRunner: string;
  /** Scans the per-node profile times. */
  profileScans: number;
  /** Longest one scan may take before its worker is treated as hung. */
  scanTimeoutMs?: number;
  /** What in the address could not be read, to show instead of ignoring. */
  problems: string[];
};
