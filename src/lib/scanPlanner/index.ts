import type { Size } from "@/lib/detection";
import type { Detection, NormalizedBox } from "@/types";
import { INPUT_SIZE } from "@/workers/detection/consts";
import type { FramePoint } from "@/workers/detection/inference";
import {
  FOLLOW_MAX_MISSES,
  FRAME_CENTER,
  LOOK_BOX_SCALE,
  LOOK_CANDIDATE_FLOOR,
  MIN_LOOK_GAIN,
  REJECTED_LOOK_MS,
  REJECTED_LOOK_RADIUS,
  SWEEP_FIT_EPSILON,
} from "./consts";
import type { Look, PlanOptions, PlannerState, ScanView } from "./types";

export * from "./consts";
export * from "./types";

/**
 * Picks the square each scan reads. Every scan is still one model run at the
 * usual pacing, so nothing here changes how busy the GPU is, only where it
 * looks. Pure, and stepped once per worker reply like the tracker.
 */
export const initialPlannerState = (): PlannerState => ({
  turn: 0,
  pending: undefined,
  following: undefined,
  rejected: [],
});

/** The centered square: every full-view scan with the sweep off. */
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

const boxCenter = (box: NormalizedBox): FramePoint => ({
  x: (box.xmin + box.xmax) / 2,
  y: (box.ymin + box.ymax) / 2,
});

/**
 * The look a sighting earns, or none when a look would show it barely larger
 * than the full view already does. Never smaller than the model's input, so a
 * look is native camera pixels and never an upscale, and measured off the
 * granted frame, so a camera that granted less than asked gets fewer looks
 * rather than soft ones.
 */
export const lookFor = (box: NormalizedBox, frame: Size): Look | undefined => {
  const longest = Math.max(
    (box.xmax - box.xmin) * frame.width,
    (box.ymax - box.ymin) * frame.height,
  );
  const side = Math.max(INPUT_SIZE, LOOK_BOX_SCALE * longest);
  return Math.min(frame.width, frame.height) / side >= MIN_LOOK_GAIN
    ? { center: boxCenter(box), side }
    : undefined;
};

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

const lookView = ({ center, side }: Look): ScanView => ({
  kind: "look",
  center,
  side,
});

/** The look the next scan takes, if it is a look's turn. */
const plannedLook = (
  state: PlannerState,
  { secondLook }: PlanOptions,
): Look | undefined => {
  if (!secondLook) {
    return undefined;
  }
  return (
    state.pending ??
    (state.following?.lookNext ? state.following.look : undefined)
  );
};

/** Whether the next scan is a second look. The frame's size cannot change it. */
export const looksNext = (state: PlannerState, options: PlanOptions): boolean =>
  plannedLook(state, options) !== undefined;

/** The view the next scan reads. */
export const planView = (
  state: PlannerState,
  frame: Size,
  options: PlanOptions,
): ScanView => {
  const look = plannedLook(state, options);
  if (look) {
    return lookView(look);
  }
  return options.sweep ? sweepView(state.turn, frame) : centeredView();
};

/**
 * Fold one scan's detections into the plan. `detections` is everything at or
 * above LOOK_CANDIDATE_FLOOR, and every one of them can earn a look;
 * `threshold` is what a look has to find to be followed. Only the planner
 * reads the ones below it.
 */
export const observeScan = (
  state: PlannerState,
  view: ScanView,
  frame: Size,
  detections: Detection[],
  threshold: number,
  at: number,
  { secondLook }: PlanOptions,
): PlannerState => {
  if (!secondLook) {
    return { ...initialPlannerState(), turn: state.turn + 1 };
  }
  const confirmed = strongest(detections.filter((d) => d.score >= threshold));
  const rejected = state.rejected.filter((spot) => spot.until > at);

  if (view.kind === "look") {
    if (confirmed) {
      // Followed until the full view can hold it, which is when a look would
      // no longer show it any larger.
      const look = lookFor(confirmed.box, frame);
      return {
        turn: state.turn,
        pending: undefined,
        following: look ? { look, misses: 0, lookNext: false } : undefined,
        rejected,
      };
    }
    if (state.pending) {
      // Leave the spot alone for a while, or one stubborn lookalike would take
      // every other scan for the whole drive.
      return {
        turn: state.turn,
        pending: undefined,
        following: undefined,
        rejected: [
          ...rejected,
          { center: view.center, until: at + REJECTED_LOOK_MS },
        ],
      };
    }
    const misses = (state.following?.misses ?? 0) + 1;
    return {
      turn: state.turn,
      pending: undefined,
      following:
        state.following && misses <= FOLLOW_MAX_MISSES
          ? { ...state.following, misses, lookNext: false }
          : undefined,
      rejected,
    };
  }

  if (state.following) {
    // Looks and full views take turns, so the target is seen every other scan
    // and the rest of the road every other one.
    return {
      turn: state.turn + 1,
      pending: undefined,
      following: { ...state.following, lookNext: true },
      rejected,
    };
  }
  // Whatever it scored: a sighting the full view is already sure of gets its
  // look too, since the look is the reading at full detail.
  const candidate = strongest(
    detections.filter(
      (d) =>
        d.score >= LOOK_CANDIDATE_FLOOR &&
        lookFor(d.box, frame) !== undefined &&
        !rejected.some(
          (spot) =>
            separation(spot.center, boxCenter(d.box), frame) <
            REJECTED_LOOK_RADIUS,
        ),
    ),
  );
  return {
    turn: state.turn + 1,
    pending: candidate ? lookFor(candidate.box, frame) : undefined,
    following: undefined,
    rejected,
  };
};

/**
 * Fold in a full-view scan the scene-change gate answered without the model.
 * Its turn is spent and nothing else moves: an unchanged picture cannot have
 * lost what the last scan of it found. A look is never skipped.
 */
export const observeSkip = (state: PlannerState): PlannerState => ({
  ...state,
  turn: state.turn + 1,
  following: state.following
    ? { ...state.following, lookNext: true }
    : undefined,
});
