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
  secondLook: false,
};

/** What the app does today: a 1080p stream, each scan one step of the sweep. */
export const SWEEP_ARM: ReplayArm = {
  name: "sweep",
  stream: { width: 1_920, height: 1_080 },
  sweep: true,
  secondLook: false,
};

/** The sweep, with the scan after a weak sighting spent on a closer look. */
export const LOOK_ARM: ReplayArm = {
  name: "look",
  stream: { width: 1_920, height: 1_080 },
  sweep: true,
  secondLook: true,
};

/** The same on a 4K stream, where a look has four times the detail to find. */
export const LOOK_4K_ARM: ReplayArm = {
  name: "look-4k",
  stream: { width: 3_840, height: 2_160 },
  sweep: true,
  secondLook: true,
};

/** The arms a run scores unless one is named; a 4K arm needs 4K clips. */
export const DEFAULT_ARMS: readonly ArmName[] = ["centered", "sweep", "look"];

export const ARMS: Readonly<Record<ArmName, ReplayArm>> = {
  centered: CENTERED_ARM,
  sweep: SWEEP_ARM,
  look: LOOK_ARM,
  "look-4k": LOOK_4K_ARM,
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
