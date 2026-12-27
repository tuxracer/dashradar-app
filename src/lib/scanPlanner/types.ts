import type { FramePoint } from "@/workers/detection/inference";

/**
 * What a scan reads. `wide` is the centered square; `sweep` is one of the
 * squares a sweep steps through to cover the frame side to side; `look` is a
 * smaller square of native camera pixels aimed at something a scan reported.
 */
export type ScanViewKind = "wide" | "sweep" | "look";

/** The square one scan reads, as the center and size the capture uses. */
export type ScanView = {
  kind: ScanViewKind;
  center: FramePoint;
  /** Edge in frame pixels; the frame's whole short edge when absent. */
  side?: number;
};

/** Where a look is aimed and how large a square it reads, in frame pixels. */
export type Look = { center: FramePoint; side: number };

/** Which of the planner's behaviors are switched on. */
export type PlanOptions = {
  /** Step full-view scans across the frame instead of reading its middle. */
  sweep: boolean;
  /** Spend the scan after a weak sighting on a closer look at it. */
  secondLook: boolean;
};

export type PlannerState = {
  /** Full-view scans taken so far, which is the sweep's position. */
  turn: number;
  /** A weak sighting waiting for its look. */
  pending: Look | undefined;
  /**
   * A target a look confirmed and the full view cannot hold yet: where to look,
   * the looks in a row that came back without it, and whether the next scan is
   * its look or the full view's turn.
   */
  following: { look: Look; misses: number; lookNext: boolean } | undefined;
  /** Spots a look came back empty from, until each one's expiry. */
  rejected: Array<{ center: FramePoint; until: number }>;
};
