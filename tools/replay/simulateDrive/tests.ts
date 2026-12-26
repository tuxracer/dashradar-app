// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { ScanView } from "@/lib/scanPlanner";
import type { RawDetection } from "@/types";
import { INPUT_SIZE } from "@/workers/detection/consts";
import { BASELINE_ARM, RANGE_ARM, simulateDrive } from ".";
import type { InferFrame, ScanFrame } from ".";

const FRAME_BYTES = INPUT_SIZE * INPUT_SIZE * 4;
const BRIGHT = 200;
/** Marks which kind of view a fake frame was taken for, in its first byte. */
const KIND_MARK: Record<ScanView["kind"], number> = {
  wide: 1,
  far: 2,
  look: 3,
  sweep: 4,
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
      arm: BASELINE_ARM,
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
      arm: BASELINE_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: movingScan(),
      infer: nothing,
    });
    expect(timeline.map((entry) => entry.capturedAtSec)).toEqual([0, 1, 2, 3]);
  });

  it("drops a scan whose result would land after the clip ends", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 1.2,
      arm: BASELINE_ARM,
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
      arm: BASELINE_ARM,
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
      arm: BASELINE_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: stillScan,
      infer: async () => [detection(0.9)],
    });
    expect(timeline[0].ran).toBe(true);
    expect(timeline[1].ran).toBe(false);
    expect(timeline[1].signal).toBe(timeline[0].signal);
    expect(timeline[1].signal).toBeGreaterThan(0);
  });

  it("never raises the signal on a detection under the threshold", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 8,
      arm: RANGE_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: movingScan(),
      infer: async () => [detection(0.4)],
    });
    expect(timeline.length).toBeGreaterThan(4);
    expect(timeline.every((entry) => entry.signal === 0)).toBe(true);
    expect(timeline[0].topScore).toBe(0.4);
  });

  it("does not decode weak sightings for the baseline arm", async () => {
    const infer = vi.fn(nothing);
    await simulateDrive({
      durationSec: 1,
      arm: BASELINE_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      threshold: 0.65,
      scan: movingScan(),
      infer,
    });
    expect(infer.mock.calls[0][1]).toBe(0.65);
  });

  // The model sees the car weakly in the shrunk wide view and well in a tile.
  const farCar: InferFrame = async (rgba512) =>
    rgba512[0] === KIND_MARK.look
      ? [detection(0.9, 0.5)]
      : rgba512[0] === KIND_MARK.wide
        ? [detection(0.4)]
        : [];

  it("spends the scan after a weak wide sighting on a look at that spot", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 3,
      arm: RANGE_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: movingScan(),
      infer: farCar,
    });
    expect(timeline[0].view.kind).toBe("wide");
    expect(timeline[0].signal).toBe(0);
    expect(timeline[1].view.kind).toBe("look");
    // A quarter of the way across the centered 1080 square of a 1920 frame.
    expect(timeline[1].view.center.x).toBeCloseTo((420 + 270) / 1920);
    expect(timeline[1].signal).toBeGreaterThan(0);
  });

  it("leaves the baseline arm blind to the same car", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 6,
      arm: BASELINE_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: movingScan(),
      infer: farCar,
    });
    expect(timeline.every((entry) => entry.view.kind === "wide")).toBe(true);
    expect(timeline.every((entry) => entry.signal === 0)).toBe(true);
  });

  it("always runs the model on a look, however still the scene", async () => {
    const { timeline } = await simulateDrive({
      durationSec: 6,
      arm: RANGE_ARM,
      device: { roundTripMs: 300, skipRoundTripMs: 50 },
      scan: stillScan,
      infer: farCar,
    });
    const looks = timeline.filter((entry) => entry.view.kind === "look");
    expect(looks.length).toBeGreaterThan(1);
    expect(looks.every((entry) => entry.ran)).toBe(true);
  });
});
