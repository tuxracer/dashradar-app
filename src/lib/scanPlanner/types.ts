import type { FramePoint } from "@/workers/detection/inference";

/**
 * What a scan is for. `wide` is the whole centered square shrunk to the model's
 * input; `far` is a tile of native camera pixels on the horizon; `look` is the
 * same tile aimed at something a scan just reported; `sweep` is one of the
 * full-height squares a sweep steps through to cover the frame side to side.
 */
export type ScanViewKind = "wide" | "far" | "look" | "sweep";

/** The region one scan reads, as the crop factor and center the capture uses. */
export type ScanView = {
  kind: ScanViewKind;
  zoom: number;
  center: FramePoint;
};

export type PlannerState = {
  /** Idle scans taken so far; its parity alternates wide and far. */
  turn: number;
  /** A weak sighting waiting for its second look. */
  pending: FramePoint | undefined;
  /**
   * A confirmed target a tile is following: where it was last seen, the scans
   * spent on it, and the looks in a row that came back without it.
   */
  following: { center: FramePoint; scans: number; misses: number } | undefined;
  /** The wide view holds a confirmed target, so nothing is spent elsewhere. */
  holdingWide: boolean;
  /** Spots a second look came back empty from, until each one's expiry. */
  rejected: Array<{ center: FramePoint; until: number }>;
};
