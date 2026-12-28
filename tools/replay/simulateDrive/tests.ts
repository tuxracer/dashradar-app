// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { ScanView } from "@/lib/scanPlanner";
import type { RawDetection } from "@/types";
import { INPUT_SIZE } from "@/workers/detection/consts";
import { CENTERED_ARM, LOOK_ARM, SWEEP_ARM, simulateDrive } from ".";
import type { InferFrame, ScanFrame } from ".";

const FRAME_BYTES = INPUT_SIZE * INPUT_SIZE * 4;
const BRIGHT = 200;
/** Marks which kind of view a fake frame was taken for, in its first byte. */
const KIND_MARK: Record<ScanView["kind"], number> = {
  wide: 1,
  sweep: 2,
  look: 3,
};

const frame = (view: ScanView, lit: boolean) => {
  const rgba512 = new Uint8ClampedArray(FRAME_BYTES);
  if (lit) {
    // The whole bottom half, so one tile moves far more than the frame's mean.
    rgba512.fill(BRIGHT, FRAME_BYTES / 2);
  }
  rgba512[0] = KIND_MARK[view.kind];
  return { rgba512 };
};

/** A road that never changes. */
const stillScan: ScanFrame = async (view) => frame(view, false);

/** A road that looks different at every scan. */
const movingScan = (): ScanFrame => {
  let lit = false;
  return async (view) => {
    lit = !lit;
    return frame(view, lit);
  };
};

const detection = (score: number, cx = 0.25): RawDetection => ({
  label: "police",
  score,
  box: { xmin: cx - 0.01, ymin: 0.49, xmax: cx + 0.01, ymax: 0.51 },
});

const nothing: InferFrame = async () => [];

describe("simulateDrive", () => {
  it("lands each result a round trip after its capture and rests the pacing delay", async () => {
    const { timeline, busyShare } = await simulateDrive({
      durationSec: 4,
      arm: CENTERED_ARM,
      device: { roundTripMs: 600, skipRoundTripMs: 50 },
      scan: movingScan(),
      infer: nothing,
    });
    // Past the ramp, a 600 ms round trip rests 1.2 times itself.
    expect(timeline.map((entry) => entry.capturedAtSec)).toEqual([
      0, 1.32, 2.64,
    ]);
    expect(timeline.map((entry) => entry.atSec)).toEqual([0.6, 1.92, 3.24]);
    expect(busyShare).toBeCloseTo(1.8 / 4);
  });

  it("holds a fast device to the one second floor", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 3.5,
      arm: CENTERED_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: movingScan(),
      infer: nothing,
    });
    expect(timeline.map((entry) => entry.capturedAtSec)).toEqual([0, 1, 2, 3]);
  });

  it("drops a scan whose result would land after the clip ends", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 1.2,
      arm: CENTERED_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: movingScan(),
      infer: nothing,
    });
    expect(timeline).toHaveLength(1);
  });

  it("skips a still scene without the model and forces a scan at the backstop", async () => {
    const infer = vi.fn(nothing);
    const { timeline, modelRuns, skips, busyMs } = await simulateDrive({
      durationSec: 25,
      arm: CENTERED_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: stillScan,
      infer,
    });
    const ranAt = timeline
      .filter((entry) => entry.ran)
      .map((entry) => entry.capturedAtSec);
    expect(ranAt).toHaveLength(3);
    expect(ranAt[0]).toBe(0);
    // Ten seconds after a result landed, not after its capture.
    expect(ranAt[1]).toBeCloseTo(11);
    expect(ranAt[2]).toBeCloseTo(22);
    expect(infer).toHaveBeenCalledTimes(3);
    expect(modelRuns).toBe(3);
    expect(skips).toBe(timeline.length - 3);
    expect(busyMs).toBe(900);
    // A skip answers in its own round trip and the floor still spaces captures.
    expect(timeline[1].atSec).toBeCloseTo(1.05);
    expect(timeline[2].capturedAtSec).toBeCloseTo(2);
  });

  it("holds the signal across a skip instead of clearing it", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 4,
      arm: CENTERED_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: stillScan,
      infer: async () => [detection(0.95)],
    });
    expect(timeline[0].ran).toBe(true);
    expect(timeline[1].ran).toBe(false);
    expect(timeline[1].signal).toBe(timeline[0].signal);
    expect(timeline[1].signal).toBeGreaterThan(0);
  });

  it("never raises the signal on a detection under the threshold", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 8,
      arm: SWEEP_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: movingScan(),
      infer: async () => [detection(0.4)],
    });
    expect(timeline.length).toBeGreaterThan(4);
    expect(timeline.every((entry) => entry.signal === 0)).toBe(true);
  });

  it("asks the model for nothing under the threshold", async () => {
    const infer = vi.fn(nothing);
    await simulateDrive({
      durationSec: 1,
      arm: CENTERED_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      threshold: 0.65,
      scan: movingScan(),
      infer,
    });
    expect(infer.mock.calls[0][1]).toBe(0.65);
  });

  it("keeps the centered arm on the one middle square", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 4,
      arm: CENTERED_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: movingScan(),
      infer: nothing,
    });
    expect(timeline.every((entry) => entry.view.kind === "wide")).toBe(true);
  });

  it("steps the sweep arm from one side of the stream to the other and back", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 4,
      arm: SWEEP_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: movingScan(),
      infer: nothing,
    });
    const xs = timeline.map((entry) => entry.view.center.x);
    expect(xs[0]).toBeLessThan(0.5);
    expect(xs[1]).toBeGreaterThan(0.5);
    expect(xs[2]).toBe(xs[0]);
    expect(xs[3]).toBe(xs[1]);
  });

  it("gates each sweep position against its own last scan", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 5,
      arm: SWEEP_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: stillScan,
      infer: nothing,
    });
    // Each side is new the first time it is read, and still after that.
    expect(timeline.map((entry) => entry.ran)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  // The model sees the car weakly in the shrunk full view and well in a look.
  const farCar: InferFrame = async (rgba512) =>
    rgba512[0] === KIND_MARK.look ? [detection(0.95, 0.5)] : [detection(0.4)];

  it("spends the scan after a weak sighting on a look, and alerts from it", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 3,
      arm: LOOK_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: movingScan(),
      infer: farCar,
    });
    expect(timeline[0].view.kind).toBe("sweep");
    expect(timeline[0].signal).toBe(0);
    expect(timeline[0].topScore).toBe(0.4);
    expect(timeline[1].view.kind).toBe("look");
    // A quarter of the way across the left 1080 square of a 1920 frame.
    expect(timeline[1].view.center.x).toBeCloseTo(270 / 1920);
    expect(timeline[1].signal).toBeGreaterThan(0);
  });

  it("leaves the sweep arm blind to the same car", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 6,
      arm: SWEEP_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: movingScan(),
      infer: farCar,
    });
    expect(timeline.every((entry) => entry.view.kind === "sweep")).toBe(true);
    expect(timeline.every((entry) => entry.signal === 0)).toBe(true);
  });

  it("always runs the model on a look, however still the scene", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 8,
      arm: LOOK_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: stillScan,
      infer: farCar,
    });
    const looks = timeline.filter((entry) => entry.view.kind === "look");
    expect(looks.length).toBeGreaterThan(1);
    expect(looks.every((entry) => entry.ran)).toBe(true);
  });
});
