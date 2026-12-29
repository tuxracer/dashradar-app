import type { RemoteHostSnapshot } from "./types";

/** A host before anything has joined or loaded. */
export const INITIAL_HOST_SNAPSHOT: RemoteHostSnapshot = {
  peers: 0,
  model: "idle",
  modelName: undefined,
  progress: undefined,
  error: undefined,
  linkError: undefined,
  scans: 0,
  inferenceMs: 0,
  stages: undefined,
  network: undefined,
  path: undefined,
};

/**
 * How often the host publishes its scan count and timing. A readout, so it is
 * sampled on a clock instead of redrawing the screen for every frame served.
 */
export const HOST_STATS_INTERVAL_MS = 500;

/** How many recent frames the host's network summary covers. */
export const NETWORK_WINDOW = 30;
