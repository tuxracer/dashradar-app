import type { Size } from "@/lib/detection";
import type { Detection, NormalizedBox } from "@/types";
import { INPUT_SIZE } from "@/workers/detection/consts";
import type { FramePoint } from "@/workers/detection/inference";
import {
  CANDIDATE_FLOOR,
  FAR_VIEW_CENTER,
  FOLLOW_MAX_MISSES,
  FOLLOW_WIDE_EVERY,
  MIN_TILE_ZOOM,
  REJECTED_LOOK_MS,
  REJECTED_LOOK_RADIUS,
  SWEEP_FIT_EPSILON,
  TILE_FIT_PX,
} from "./consts";
import type { PlannerState, ScanView } from "./types";

export * from "./consts";
export * from "./types";

/**
 * Long range without more inference: each scan is still one model run at the
 * usual pacing, and what changes is where it looks. Idle scans alternate the
 * wide view with a native tile on the horizon, a weak sighting in the wide view
 * earns one closer look, and a confirmed distant target is followed. Pure, and
 * stepped once per worker reply like the tracker.
 */
export const initialPlannerState = (): PlannerState => ({
  turn: 0,
  pending: undefined,
  following: undefined,
  holdingWide: false,
  rejected: [],
});

/** The centered square at crop factor `zoom`: every scan with long range off. */
export const fixedView = (zoom: number): ScanView => ({
  kind: "wide",
  zoom,
  center: FAR_VIEW_CENTER,
});

/**
 * The squares a sweep reads: the size the zoom gives them, side by side along
 * the frame's long edge through its middle, as few as cover it. The centered square alone leaves the sides of a
 * wide frame unread, which is where a patrol car parked on the shoulder or
 * waiting on a cross street sits. The squares overlap rather than leave a gap,
 * so the ends are spaced evenly from one edge to the other.
 */
export const sweepViews = (frame: Size, zoom = 1): ScanView[] => {
  const side = Math.min(frame.width, frame.height) / Math.max(1, zoom);
  const long = Math.max(frame.width, frame.height);
  // The epsilon keeps a frame a rounding error off square at one view.
  const count = Math.max(1, Math.ceil(long / side - SWEEP_FIT_EPSILON));
  if (count === 1) {
    return [fixedView(zoom)];
  }
  return Array.from({ length: count }, (_, index) => {
    const along = (side / 2 + (index * (long - side)) / (count - 1)) / long;
    return {
      kind: "sweep",
      zoom,
      center:
        frame.width >= frame.height
          ? { x: along, y: 0.5 }
          : { x: 0.5, y: along },
    };
  });
};

/** The view a sweep's `turn`-th scan reads, starting over past the last. */
export const sweepView = (turn: number, frame: Size, zoom = 1): ScanView => {
  const views = sweepViews(frame, zoom);
  return views[turn % views.length];
};

/** A sweep's state after any scan: the next view's turn, and nothing else. */
export const advanceSweep = (state: PlannerState): PlannerState => ({
  ...initialPlannerState(),
  turn: state.turn + 1,
});

/**
 * The largest crop factor that still reads at least the model's input in native
 * pixels. Measured off the granted frame, never the requested one, so a tile is
 * never upscaled on a camera that granted less than was asked for.
 */
export const nativeTileZoom = (frame: Size): number =>
  Math.min(frame.width, frame.height) / INPUT_SIZE;

const boxCenter = (box: NormalizedBox): FramePoint => ({
  x: (box.xmin + box.xmax) / 2,
  y: (box.ymin + box.ymax) / 2,
});

/** Whether a box is small enough, in native pixels, to sit well inside a tile. */
const fitsTile = (box: NormalizedBox, frame: Size): boolean =>
  (box.ymax - box.ymin) * frame.height < TILE_FIT_PX;

/** Distance between two points as a fraction of the frame's short edge. */
const separation = (a: FramePoint, b: FramePoint, frame: Size): number =>
  Math.hypot((a.x - b.x) * frame.width, (a.y - b.y) * frame.height) /
  Math.min(frame.width, frame.height);

const strongest = (detections: Detection[]): Detection | undefined =>
  detections.reduce<Detection | undefined>(
    (best, candidate) =>
      best === undefined || candidate.score > best.score ? candidate : best,
    undefined,
  );

/** The view the next scan reads. */
export const planView = (state: PlannerState, frame: Size): ScanView => {
  const zoom = nativeTileZoom(frame);
  if (zoom < MIN_TILE_ZOOM) {
    return fixedView(1);
  }
  if (state.pending) {
    return { kind: "look", zoom, center: state.pending };
  }
  if (state.following) {
    return state.following.scans % FOLLOW_WIDE_EVERY === FOLLOW_WIDE_EVERY - 1
      ? fixedView(1)
      : { kind: "look", zoom, center: state.following.center };
  }
  if (state.holdingWide || state.turn % 2 === 0) {
    return fixedView(1);
  }
  return { kind: "far", zoom, center: FAR_VIEW_CENTER };
};

/**
 * Fold one scan's detections into the plan. `detections` is everything at or
 * above CANDIDATE_FLOOR; `threshold` separates what the driver is alerted to
 * from what only earns a second look. Only the planner reads the weak ones.
 */
export const observeScan = (
  state: PlannerState,
  view: ScanView,
  frame: Size,
  detections: Detection[],
  threshold: number,
  at: number,
): PlannerState => {
  const confirmed = strongest(detections.filter((d) => d.score >= threshold));
  let rejected = state.rejected.filter((spot) => spot.until > at);
  // A second look that confirmed nothing: leave that spot alone for a while, or
  // one stubborn lookalike would take every other scan for the whole drive.
  if (view.kind === "look" && state.pending && !confirmed) {
    rejected = [
      ...rejected,
      { center: state.pending, until: at + REJECTED_LOOK_MS },
    ];
  }

  // A target a tile confirmed stays in tiles until it outgrows one: the wide
  // view may not see it yet, and handing it over early would drop it.
  let following: PlannerState["following"];
  if (confirmed && view.kind !== "wide" && fitsTile(confirmed.box, frame)) {
    following = {
      center: boxCenter(confirmed.box),
      scans: (state.following?.scans ?? -1) + 1,
      misses: 0,
    };
  } else if (state.following && !confirmed) {
    // The wide scan taken while following cannot see the target, so its silence
    // says nothing; a look's silence counts against the follow.
    const misses = state.following.misses + (view.kind === "wide" ? 0 : 1);
    if (misses <= FOLLOW_MAX_MISSES) {
      following = {
        ...state.following,
        scans: state.following.scans + 1,
        misses,
      };
    }
  }

  // Only a view that shrank the picture leaves anything for a tile to add.
  const gain = nativeTileZoom(frame) / view.zoom;
  const candidate =
    confirmed || following || gain < MIN_TILE_ZOOM
      ? undefined
      : strongest(
          detections.filter(
            (d) =>
              d.score >= CANDIDATE_FLOOR &&
              fitsTile(d.box, frame) &&
              !rejected.some(
                (spot) =>
                  separation(spot.center, boxCenter(d.box), frame) <
                  REJECTED_LOOK_RADIUS,
              ),
          ),
        );

  return {
    turn: view.kind === "look" ? state.turn : state.turn + 1,
    pending: candidate ? boxCenter(candidate.box) : undefined,
    following,
    holdingWide: confirmed !== undefined && following === undefined,
    rejected,
  };
};

/**
 * Fold in a scan the scene-change gate answered without the model. The view's
 * turn is spent, and nothing else moves: an unchanged picture cannot have lost
 * what the last scan of it found.
 */
export const observeSkip = (
  state: PlannerState,
  view: ScanView,
): PlannerState => ({
  ...state,
  turn: view.kind === "look" ? state.turn : state.turn + 1,
  following: state.following
    ? { ...state.following, scans: state.following.scans + 1 }
    : undefined,
});
