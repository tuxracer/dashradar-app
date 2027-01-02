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
  videoElement: undefined,
  videoStream: undefined,
  video: undefined,
  path: undefined,
};

/**
 * How often the host publishes its scan count and timing. A readout, so it is
 * sampled on a clock instead of redrawing the screen for every frame served.
 */
export const HOST_STATS_INTERVAL_MS = 500;

/** How many recent frames the host's network summary covers. */
export const NETWORK_WINDOW = 30;

/** How long the video loop rests when it has nothing to scan. */
export const VIDEO_IDLE_MS = 250;

/**
 * How long the video loop waits to be told of a new frame before checking the
 * clock on the video itself, in case the browser never says.
 */
export const VIDEO_FRAME_POLL_MS = 100;
