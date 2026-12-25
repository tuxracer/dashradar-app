import type { BenchMode, Protocol } from "./types";

export const PROTOCOLS: Readonly<Record<BenchMode, Protocol>> = {
  quick: {
    warmupScans: 3,
    unpacedRounds: 4,
    unpacedBlock: 5,
    pacedScans: 12,
    matchFrames: 24,
    videoEverySec: 2,
  },
  full: {
    warmupScans: 3,
    unpacedRounds: 8,
    unpacedBlock: 5,
    pacedScans: 30,
    matchFrames: 300,
    videoEverySec: 1,
  },
};

/** Address parameter for each protocol count, so a test can shrink a run. */
export const PROTOCOL_PARAMS: Readonly<Record<keyof Protocol, string>> = {
  warmupScans: "warmup",
  unpacedRounds: "rounds",
  unpacedBlock: "block",
  pacedScans: "paced",
  matchFrames: "matchFrames",
  videoEverySec: "videoEvery",
};

/** Scans the per-node profile times after the runner's own warm-up run. */
export const DEFAULT_PROFILE_SCANS = 6;
