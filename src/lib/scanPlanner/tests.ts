import { describe, expect, it } from "vitest";
import { CONFIDENCE_THRESHOLD } from "@/lib/detection";
import type { Size } from "@/lib/detection";
import {
  CANDIDATE_FLOOR,
  fixedView,
  FOLLOW_MAX_MISSES,
  initialPlannerState,
  observeScan,
  observeSkip,
  planView,
  REJECTED_LOOK_MS,
  sweepView,
  sweepViews,
} from "@/lib/scanPlanner";
import type { PlannerState, ScanView } from "@/lib/scanPlanner";
import type { Detection } from "@/types";
import { INPUT_SIZE } from "@/workers/detection/consts";
import { centerCropRegion } from "@/workers/detection/inference";

const HD: Size = { width: 1920, height: 1080 };

/** A detection `heightPx` native pixels tall, centered on a point of an HD frame. */
const sighting = (
  score: number,
  heightPx = 20,
  x = 0.6,
  y = 0.45,
): Detection => {
  const halfH = heightPx / HD.height / 2;
  const halfW = (heightPx * 1.5) / HD.width / 2;
  return {
    label: "police",
    score,
    box: { xmin: x - halfW, ymin: y - halfH, xmax: x + halfW, ymax: y + halfH },
  };
};

const WEAK = (CANDIDATE_FLOOR + CONFIDENCE_THRESHOLD) / 2;
const STRONG = 0.9;

/** Plan a view, answer it with `detections`, and return both. */
const scan = (
  state: PlannerState,
  detections: Detection[] = [],
  at = 0,
  frame = HD,
): { view: ScanView; state: PlannerState } => {
  const view = planView(state, frame);
  return {
    view,
    state: observeScan(
      state,
      view,
      frame,
      detections,
      CONFIDENCE_THRESHOLD,
      at,
    ),
  };
};

/** The kinds of the next `count` views when every scan comes back empty. */
const idleKinds = (state: PlannerState, count: number, frame = HD) => {
  const kinds: string[] = [];
  let current = state;
  for (let i = 0; i < count; i += 1) {
    const step = scan(current, [], 0, frame);
    kinds.push(step.view.kind);
    current = step.state;
  }
  return kinds;
};

describe("idle rotation", () => {
  it("alternates the wide view with a far tile", () => {
    expect(idleKinds(initialPlannerState(), 4)).toEqual([
      "wide",
      "far",
      "wide",
      "far",
    ]);
  });

  it("cuts every tile from at least the model's input in native pixels", () => {
    // The never-upscale rule, on frames that do not divide evenly too.
    for (const frame of [
      HD,
      { width: 1280, height: 720 },
      { width: 1024, height: 1024 },
    ]) {
      const far = scan(
        scan(initialPlannerState(), [], 0, frame).state,
        [],
        0,
        frame,
      ).view;
      const { side } = centerCropRegion(
        frame.width,
        frame.height,
        far.zoom,
        far.center,
      );
      expect(side).toBeGreaterThanOrEqual(INPUT_SIZE);
    }
  });

  it("stays on the wide view when the stream is barely larger than the input", () => {
    // A camera that granted less than was asked for: a tile would add nothing,
    // and cutting one anyway would halve how often the road is read.
    const small = { width: 720, height: 600 };
    expect(idleKinds(initialPlannerState(), 3, small)).toEqual([
      "wide",
      "wide",
      "wide",
    ]);
  });

  it("spends a view's turn when the gate skips it", () => {
    const state = initialPlannerState();
    const skipped = observeSkip(state, planView(state, HD));
    expect(planView(skipped, HD).kind).toBe("far");
  });
});

describe("second looks", () => {
  it("aims a native tile at a weak sighting from the wide view", () => {
    const weak = sighting(WEAK);
    const { state } = scan(initialPlannerState(), [weak]);
    const look = planView(state, HD);
    expect(look.kind).toBe("look");
    const region = centerCropRegion(
      HD.width,
      HD.height,
      look.zoom,
      look.center,
    );
    // The sighting sits inside the region the look reads.
    expect(region.sx).toBeLessThan(0.6 * HD.width);
    expect(region.sx + region.side).toBeGreaterThan(0.6 * HD.width);
    expect(region.sy).toBeLessThan(0.45 * HD.height);
    expect(region.sy + region.side).toBeGreaterThan(0.45 * HD.height);
  });

  it("returns to the rotation where it left off after a look", () => {
    const afterWide = scan(initialPlannerState(), [sighting(WEAK)]).state;
    const afterLook = scan(afterWide).state;
    expect(planView(afterLook, HD).kind).toBe("far");
  });

  it("leaves a spot alone after a look there found nothing", () => {
    // Otherwise one stubborn lookalike takes every other scan for the drive.
    let state = scan(initialPlannerState(), [sighting(WEAK)]).state;
    state = scan(state, [], 1_000).state;
    state = scan(state, [], 2_000).state;
    const again = scan(state, [sighting(WEAK)], 3_000);
    expect(again.view.kind).toBe("wide");
    expect(planView(again.state, HD).kind).toBe("far");
  });

  it("looks at the same spot again once the rejection has expired", () => {
    let state = scan(initialPlannerState(), [sighting(WEAK)]).state;
    state = scan(state, [], 1_000).state;
    state = scan(state, [], 2_000).state;
    const later = 1_000 + REJECTED_LOOK_MS + 1;
    state = scan(state, [sighting(WEAK)], later).state;
    expect(planView(state, HD).kind).toBe("look");
  });

  it("still looks at a weak sighting somewhere else", () => {
    let state = scan(initialPlannerState(), [sighting(WEAK)]).state;
    state = scan(state, [], 1_000).state;
    state = scan(state, [], 2_000).state;
    state = scan(state, [sighting(WEAK, 20, 0.3, 0.5)], 3_000).state;
    expect(planView(state, HD).kind).toBe("look");
  });

  it("does not look again at what a tile already read at full detail", () => {
    // A weak sighting in the far tile has no more pixels to be given.
    const afterWide = scan(initialPlannerState()).state;
    const far = scan(afterWide, [sighting(WEAK, 20, 0.5, 0.5)]);
    expect(far.view.kind).toBe("far");
    expect(planView(far.state, HD).kind).toBe("wide");
  });

  it("ignores a sighting below the candidate floor", () => {
    const { state } = scan(initialPlannerState(), [
      sighting(CANDIDATE_FLOOR - 0.05),
    ]);
    expect(planView(state, HD).kind).toBe("far");
  });

  it("does not look at a weak sighting too large for a tile", () => {
    const { state } = scan(initialPlannerState(), [sighting(WEAK, 400)]);
    expect(planView(state, HD).kind).toBe("far");
  });
});

describe("following a confirmed target", () => {
  /** A state whose far tile just confirmed a distant target. */
  const confirmedFar = () => {
    const afterWide = scan(initialPlannerState()).state;
    return scan(afterWide, [sighting(STRONG, 20, 0.5, 0.5)], 1_000).state;
  };

  it("keeps a tile on a target a tile confirmed, with a wide scan every third", () => {
    let state = confirmedFar();
    const kinds: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const view = planView(state, HD);
      kinds.push(view.kind);
      state = observeScan(
        state,
        view,
        HD,
        view.kind === "look" ? [sighting(STRONG, 20, 0.5, 0.5)] : [],
        CONFIDENCE_THRESHOLD,
        2_000 + i * 1_000,
      );
    }
    expect(kinds).toEqual(["look", "look", "wide", "look", "look", "wide"]);
  });

  it("moves the tile with the target", () => {
    let state = confirmedFar();
    state = scan(state, [sighting(STRONG, 24, 0.42, 0.52)], 2_000).state;
    expect(planView(state, HD).center.x).toBeCloseTo(0.42);
  });

  it("rides out a single empty look before giving the target up", () => {
    let state = confirmedFar();
    for (let miss = 0; miss < FOLLOW_MAX_MISSES; miss += 1) {
      state = scan(state, [], 2_000 + miss).state;
      expect(state.following).toBeDefined();
    }
    state = scan(state, [], 3_000).state;
    // Back in the idle rotation: nothing is followed and nothing is held.
    expect(state.following).toBeUndefined();
    expect(idleKinds(state, 2).sort()).toEqual(["far", "wide"]);
  });

  it("hands a target that has outgrown the tile to the wide view", () => {
    let state = confirmedFar();
    state = scan(state, [sighting(STRONG, 300, 0.5, 0.5)], 2_000).state;
    expect(planView(state, HD).kind).toBe("wide");
    // And stays there while the wide view keeps confirming it.
    state = scan(state, [sighting(STRONG, 300, 0.5, 0.5)], 3_000).state;
    expect(planView(state, HD).kind).toBe("wide");
  });

  it("keeps every scan on the wide view while the wide view holds a target", () => {
    // What the app does today for a near vehicle, which long range must not
    // dilute by spending alternate scans on the horizon.
    let state = initialPlannerState();
    for (let i = 0; i < 3; i += 1) {
      const step = scan(state, [sighting(STRONG, 120)], i * 1_000);
      expect(step.view.kind).toBe("wide");
      state = step.state;
    }
  });

  it("resumes the rotation once the wide view loses its target", () => {
    let state = scan(initialPlannerState(), [sighting(STRONG, 120)]).state;
    state = scan(state, [], 1_000).state;
    expect(idleKinds(state, 2).sort()).toEqual(["far", "wide"]);
  });

  it("prefers a confirmed target over a weak sighting elsewhere", () => {
    const { state } = scan(initialPlannerState(), [
      sighting(STRONG, 120, 0.3, 0.6),
      sighting(WEAK),
    ]);
    expect(planView(state, HD).kind).toBe("wide");
  });
});

describe("sweepViews", () => {
  /** The stretch of the frame's width each view reads, as fractions of it. */
  const spans = (frame: { width: number; height: number }) =>
    sweepViews(frame).map(({ center, zoom }) => {
      const half = Math.min(frame.width, frame.height) / zoom / 2 / frame.width;
      return [center.x - half, center.x + half] as const;
    });

  it.each([
    { width: 1920, height: 1080 },
    { width: 1024, height: 768 },
    { width: 2560, height: 1080 },
  ])("covers a $width x $height frame edge to edge with no gap", (frame) => {
    const covered = spans(frame);
    expect(covered[0][0]).toBeCloseTo(0);
    expect(covered[covered.length - 1][1]).toBeCloseTo(1);
    for (let index = 1; index < covered.length; index += 1) {
      // Each view starts no later than the one before it ends.
      expect(covered[index][0]).toBeLessThanOrEqual(covered[index - 1][1]);
    }
  });

  it("takes no more views than the frame needs", () => {
    expect(sweepViews({ width: 1920, height: 1080 })).toHaveLength(2);
    expect(sweepViews({ width: 2560, height: 1080 })).toHaveLength(3);
  });

  it("reads native pixels at full height, never a shrunk or stretched square", () => {
    for (const view of sweepViews({ width: 1920, height: 1080 })) {
      expect(view.zoom).toBe(1);
      expect(view.center.y).toBe(0.5);
    }
  });

  it("is the one centered square on a frame that is already square", () => {
    expect(sweepViews({ width: 1024, height: 1024 })).toEqual([fixedView(1)]);
  });

  it("takes smaller squares, and more of them, at a closer zoom", () => {
    const frame = { width: 1920, height: 1080 };
    const views = sweepViews(frame, 2);
    expect(views.length).toBeGreaterThan(sweepViews(frame).length);
    expect(views.every(({ zoom }) => zoom === 2)).toBe(true);
    const half = 1080 / 2 / 2 / 1920;
    expect(views[0].center.x - half).toBeCloseTo(0);
    expect(views[views.length - 1].center.x + half).toBeCloseTo(1);
  });

  it("sweeps down a frame held upright", () => {
    const views = sweepViews({ width: 1080, height: 1920 });
    expect(views).toHaveLength(2);
    expect(views[0].center.y).toBeLessThan(views[1].center.y);
    expect(views.every(({ center }) => center.x === 0.5)).toBe(true);
  });
});

describe("sweepView", () => {
  it("steps through the views in order and starts over", () => {
    const frame = { width: 1920, height: 1080 };
    const [left, right] = sweepViews(frame);
    expect([0, 1, 2, 3].map((turn) => sweepView(turn, frame))).toEqual([
      left,
      right,
      left,
      right,
    ]);
  });
});
