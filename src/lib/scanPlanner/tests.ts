import { describe, expect, it } from "vitest";
import { CONFIDENCE_THRESHOLD } from "@/lib/detection";
import type { Size } from "@/lib/detection";
import {
  centeredView,
  FOLLOW_MAX_MISSES,
  initialPlannerState,
  LOOK_CANDIDATE_FLOOR,
  lookFor,
  MIN_LOOK_GAIN,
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

const UHD: Size = { width: 3840, height: 2160 };
const ON = { sweep: true, secondLook: true };

/** A detection `px` native pixels across, centered on a point of a 4K frame. */
const sighting = (score: number, px = 60, x = 0.7, y = 0.45): Detection => {
  const halfW = px / UHD.width / 2;
  const halfH = px / UHD.height / 2;
  return {
    label: "police",
    score,
    box: { xmin: x - halfW, ymin: y - halfH, xmax: x + halfW, ymax: y + halfH },
  };
};

const WEAK = (LOOK_CANDIDATE_FLOOR + CONFIDENCE_THRESHOLD) / 2;
const STRONG = 0.95;

/** Plan a view, answer it with `detections`, and return both. */
const scan = (
  state: PlannerState,
  detections: Detection[] = [],
  at = 0,
  options = ON,
): { view: ScanView; state: PlannerState } => {
  const view = planView(state, UHD, options);
  return {
    view,
    state: observeScan(
      state,
      view,
      UHD,
      detections,
      CONFIDENCE_THRESHOLD,
      at,
      options,
    ),
  };
};

/** Run scans in order, each answered by the matching entry, and list the views. */
const run = (answers: Detection[][], options = ON) => {
  let state = initialPlannerState();
  return answers.map((detections, index) => {
    const step = scan(state, detections, index * 1_000, options);
    state = step.state;
    return step.view;
  });
};

describe("lookFor", () => {
  it("reads native pixels, never fewer than the model's input", () => {
    expect(lookFor(sighting(WEAK, 20).box, UHD)?.side).toBe(INPUT_SIZE);
  });

  it("widens the square for a larger sighting so the vehicle stays inside it", () => {
    const look = lookFor(sighting(WEAK, 200).box, UHD);
    expect(look?.side).toBeGreaterThan(200);
    expect(look?.side).toBeLessThan(UHD.height);
  });

  it("gives no look to a sighting the full view already shows at nearly full size", () => {
    expect(lookFor(sighting(WEAK, 800).box, UHD)).toBeUndefined();
  });

  it("gives no look on a frame barely larger than the model's input", () => {
    const small = { width: 1024, height: 576 };
    expect(small.height / INPUT_SIZE).toBeLessThan(MIN_LOOK_GAIN);
    expect(lookFor(sighting(WEAK, 20).box, small)).toBeUndefined();
  });
});

describe("second look", () => {
  it("spends the scan after a weak sighting on a look at that spot", () => {
    const [first, second] = run([[sighting(WEAK)], []]);
    expect(first.kind).toBe("sweep");
    expect(second.kind).toBe("look");
    expect(second.center.x).toBeCloseTo(0.7);
    expect(second.center.y).toBeCloseTo(0.45);
    expect(second.side).toBe(INPUT_SIZE);
  });

  it("returns to the sweep where it left off after an empty look", () => {
    const views = run([[sighting(WEAK)], [], [], []]);
    const sweep = sweepViews(UHD);
    expect(views.map((view) => view.kind)).toEqual([
      "sweep",
      "look",
      "sweep",
      "sweep",
    ]);
    // The look did not take a sweep position's turn.
    expect(views[0]).toEqual(sweep[0]);
    expect(views[2]).toEqual(sweep[1]);
    expect(views[3]).toEqual(sweep[0]);
  });

  it("leaves a spot alone after a look there found nothing", () => {
    const views = run([[sighting(WEAK)], [], [sighting(WEAK)], []]);
    expect(views[3].kind).toBe("sweep");
  });

  it("looks at the same spot again once the rejection has expired", () => {
    let { state } = scan(initialPlannerState(), [sighting(WEAK)], 0);
    ({ state } = scan(state, [], 1_000));
    ({ state } = scan(state, [sighting(WEAK)], 1_000 + REJECTED_LOOK_MS));
    expect(planView(state, UHD, ON).kind).toBe("look");
  });

  it("still looks at a weak sighting somewhere else", () => {
    const views = run([
      [sighting(WEAK)],
      [],
      [sighting(WEAK), sighting(WEAK, 60, 0.2, 0.5)],
      [],
    ]);
    expect(views[3].kind).toBe("look");
    expect(views[3].center.x).toBeCloseTo(0.2);
  });

  it("ignores a sighting below the candidate floor", () => {
    const views = run([[sighting(LOOK_CANDIDATE_FLOOR - 0.05)], []]);
    expect(views[1].kind).toBe("sweep");
  });

  it("looks at a sighting the full view is already sure of, and at the surest one", () => {
    const views = run([[sighting(STRONG), sighting(WEAK, 60, 0.2, 0.5)], []]);
    expect(views[1].kind).toBe("look");
    // Aimed at the strong sighting, not the weak one beside it.
    expect(views[1].center).toEqual(run([[sighting(STRONG)], []])[1].center);
  });

  it("never looks again at what a look already read at full detail", () => {
    // The look's own weak sighting is as clear as it gets.
    const views = run([[sighting(WEAK)], [sighting(WEAK)], []]);
    expect(views[2].kind).toBe("sweep");
  });

  it("does nothing while switched off", () => {
    const views = run([[sighting(WEAK)], [], []], {
      sweep: true,
      secondLook: false,
    });
    expect(views.map((view) => view.kind)).toEqual(["sweep", "sweep", "sweep"]);
  });

  it("looks from the centered square too, with the sweep off", () => {
    const views = run([[sighting(WEAK, 60, 0.5, 0.5)], []], {
      sweep: false,
      secondLook: true,
    });
    expect(views.map((view) => view.kind)).toEqual(["wide", "look"]);
  });
});

describe("following a confirmed target", () => {
  it("takes turns between the target and the rest of the road", () => {
    const views = run([
      [sighting(WEAK)],
      [sighting(STRONG)],
      [],
      [sighting(STRONG)],
      [],
      [sighting(STRONG)],
    ]);
    expect(views.map((view) => view.kind)).toEqual([
      "sweep",
      "look",
      "sweep",
      "look",
      "sweep",
      "look",
    ]);
    // The sweep keeps stepping underneath, so both sides are still read.
    expect(views[2].center.x).not.toBe(views[4].center.x);
  });

  it("moves the look with the target", () => {
    const views = run([
      [sighting(WEAK)],
      [sighting(STRONG, 60, 0.72, 0.46)],
      [],
      [],
    ]);
    expect(views[3].kind).toBe("look");
    expect(views[3].center.x).toBeCloseTo(0.72);
  });

  it("rides out empty looks up to the limit, then gives the target up", () => {
    const answers: Detection[][] = [[sighting(WEAK)], [sighting(STRONG)]];
    // Each miss is a full-view scan and then an empty look.
    for (let miss = 0; miss <= FOLLOW_MAX_MISSES; miss += 1) {
      answers.push([], []);
    }
    answers.push([], []);
    const kinds = run(answers).map((view) => view.kind);
    expect(kinds.slice(0, -2).filter((kind) => kind === "look")).toHaveLength(
      2 + FOLLOW_MAX_MISSES,
    );
    expect(kinds.slice(-2)).toEqual(["sweep", "sweep"]);
  });

  it("hands a target that has grown too large for a look to the full view", () => {
    const views = run([[sighting(WEAK)], [sighting(STRONG, 900)], [], []]);
    expect(views.slice(2).map((view) => view.kind)).toEqual(["sweep", "sweep"]);
  });

  it("keeps its turn when the gate skips the full view between looks", () => {
    let { state } = scan(initialPlannerState(), [sighting(WEAK)], 0);
    ({ state } = scan(state, [sighting(STRONG)], 1_000));
    expect(planView(state, UHD, ON).kind).toBe("sweep");
    expect(planView(observeSkip(state), UHD, ON).kind).toBe("look");
  });
});

describe("sweepViews", () => {
  /** The stretch of the frame's width each view reads, as fractions of it. */
  const spans = (frame: { width: number; height: number }) =>
    sweepViews(frame).map(({ center }) => {
      const half = Math.min(frame.width, frame.height) / 2 / frame.width;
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

  it("keeps every view on the frame's middle row", () => {
    for (const view of sweepViews({ width: 1920, height: 1080 })) {
      expect(view.center.y).toBe(0.5);
    }
  });

  it("is the one centered square on a frame that is already square", () => {
    expect(sweepViews({ width: 1024, height: 1024 })).toEqual([centeredView()]);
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
