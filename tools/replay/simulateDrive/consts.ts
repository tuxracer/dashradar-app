import { INPUT_SIZE } from "@/workers/detection/consts";
import type { ArmName, DeviceProfile, ReplayArm } from "./types";

export const MS_PER_SEC = 1_000;

/**
 * The sweep switched off: a stream of twice the model's input per axis, every
 * scan the whole square shrunk to the input.
 */
export const CENTERED_ARM: ReplayArm = {
  name: "centered",
  stream: { width: 2 * INPUT_SIZE, height: 2 * INPUT_SIZE },
  sweep: false,
};

/** What the app does today: a 1080p stream, each scan one step of the sweep. */
export const SWEEP_ARM: ReplayArm = {
  name: "sweep",
  stream: { width: 1_920, height: 1_080 },
  sweep: true,
};

export const ARMS: Readonly<Record<ArmName, ReplayArm>> = {
  centered: CENTERED_ARM,
  sweep: SWEEP_ARM,
};

/** Pixel 11 Pro Fold round trip, from docs/Performance.md. */
export const DEFAULT_ROUND_TRIP_MS = 587.5;

/**
 * Round trip of a scan the scene-change gate answered without the model. An
 * estimate, not a measurement; it only moves when the scan after a skip starts,
 * and the 1 s floor absorbs it.
 */
export const DEFAULT_SKIP_ROUND_TRIP_MS = 50;

export const DEFAULT_DEVICE: DeviceProfile = {
  roundTripMs: DEFAULT_ROUND_TRIP_MS,
  skipRoundTripMs: DEFAULT_SKIP_ROUND_TRIP_MS,
};
