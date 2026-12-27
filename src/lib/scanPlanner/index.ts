import type { Size } from "@/lib/detection";
import { FRAME_CENTER, SWEEP_FIT_EPSILON } from "./consts";
import type { ScanView } from "./types";

export * from "./consts";
export * from "./types";

/** The centered square: every scan with the sweep off. */
export const centeredView = (): ScanView => ({
  kind: "wide",
  center: FRAME_CENTER,
});

/**
 * The squares a sweep reads: full-height, side by side along the frame's long
 * edge through its middle, as few as cover it. The centered square alone leaves
 * the sides of a wide frame unread, which is where a patrol car parked on the
 * shoulder or waiting on a cross street sits. The squares overlap rather than
 * leave a gap, so the ends are spaced evenly from one edge to the other.
 */
export const sweepViews = (frame: Size): ScanView[] => {
  const side = Math.min(frame.width, frame.height);
  const long = Math.max(frame.width, frame.height);
  // The epsilon keeps a frame a rounding error off square at one view.
  const count = Math.max(1, Math.ceil(long / side - SWEEP_FIT_EPSILON));
  if (count === 1) {
    return [centeredView()];
  }
  return Array.from({ length: count }, (_, index) => {
    const along = (side / 2 + (index * (long - side)) / (count - 1)) / long;
    return {
      kind: "sweep",
      center:
        frame.width >= frame.height
          ? { x: along, y: 0.5 }
          : { x: 0.5, y: along },
    };
  });
};

/** The view a sweep's `turn`-th scan reads, starting over past the last. */
export const sweepView = (turn: number, frame: Size): ScanView => {
  const views = sweepViews(frame);
  return views[turn % views.length];
};
