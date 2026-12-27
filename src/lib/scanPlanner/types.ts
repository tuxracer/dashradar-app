import type { FramePoint } from "@/workers/detection/inference";

/**
 * What a scan reads. `wide` is the centered square; `sweep` is one of the
 * squares a sweep steps through to cover the frame side to side.
 */
export type ScanViewKind = "wide" | "sweep";

/** The square one scan reads, as the center the capture uses. */
export type ScanView = {
  kind: ScanViewKind;
  center: FramePoint;
};
