import type { Size } from "@/lib/detection";
import type { ScanView } from "@/lib/scanPlanner";
import type { RawDetection } from "@/types";

export type ArmName = "centered" | "sweep" | "look" | "look-4k";

const ARM_NAMES: readonly ArmName[] = ["centered", "sweep", "look", "look-4k"];

export const isArmName = (value: unknown): value is ArmName =>
  ARM_NAMES.some((name) => name === value);

/** One configuration of the app to score. */
export type ReplayArm = {
  name: ArmName;
  /** The camera stream the phone is assumed to grant. */
  stream: Size;
  /** Whether each scan steps across the stream instead of reading its middle. */
  sweep: boolean;
  /** Whether a weak sighting earns a closer look on the next scan. */
  secondLook: boolean;
};

/** How long the emulated phone takes to answer one frame. */
export type DeviceProfile = {
  /** Capture to result for a scan that ran the model. */
  roundTripMs: number;
  /** Capture to reply for a scan the scene-change gate skipped. */
  skipRoundTripMs: number;
};

/** The model's input for one view of the stream at one moment of the clip. */
export type ScanFrame = (
  view: ScanView,
  atSec: number,
) => Promise<{ rgba512: Uint8ClampedArray<ArrayBuffer> }>;

/**
 * Run the model on one input and return everything scoring at or above `floor`,
 * boxes normalized to the input.
 */
export type InferFrame = (
  rgba512: Uint8ClampedArray<ArrayBuffer>,
  floor: number,
) => Promise<RawDetection[]>;

/** One scan as the driver experienced it. */
export type TimelineEntry = {
  /** When the reply landed, which is when the display could change. */
  atSec: number;
  capturedAtSec: number;
  view: ScanView;
  /** False when the scene-change gate answered without the model. */
  ran: boolean;
  /** The meter's live signal after this reply; a skip holds the last one. */
  signal: number;
  /** Strongest score the model gave this scan, weak sightings included. */
  topScore: number;
};

export type DriveSimulation = {
  durationSec: number;
  timeline: TimelineEntry[];
  modelRuns: number;
  skips: number;
  /** Time spent on scans that ran the model. */
  busyMs: number;
  /** `busyMs` as a share of the clip. */
  busyShare: number;
};
