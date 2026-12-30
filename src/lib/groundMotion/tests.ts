import { describe, expect, it } from "vitest";
import {
  DEFAULT_MOTION_CONFIG,
  motionBox,
  observeMotion,
  startMotion,
} from "@/lib/groundMotion";
import type { GroundMotion } from "@/lib/groundMotion";
import type { NormalizedBox } from "@/types";

const config = DEFAULT_MOTION_CONFIG;

/**
 * The box of a car-shaped object at a depth and sideways offset, both in the
 * filter's ground units, standing on a road below mid-frame.
 */
const boxAt = (depth: number, lateral = 0): NormalizedBox => {
  const height = 1 / depth;
  const centerX = 0.5 + lateral * height;
  const centerY = 0.5 + 0.4 * height;
  return {
    xmin: centerX - 0.6 * height,
    ymin: centerY - height / 2,
    xmax: centerX + 0.6 * height,
    ymax: centerY + height / 2,
  };
};

/** Feeds the filter a box per step along a path, and returns where it ends. */
const follow = (
  path: (seconds: number) => NormalizedBox,
  stepMs: number,
  untilMs: number,
): GroundMotion => {
  let motion = startMotion(path(0), 0, config);
  for (let at = stepMs; at <= untilMs; at += stepMs) {
    motion = observeMotion(motion, path(at / 1_000), at, config);
  }
  return motion;
};

const expectBoxClose = (actual: NormalizedBox, expected: NormalizedBox) => {
  expect(actual.xmin).toBeCloseTo(expected.xmin, 2);
  expect(actual.ymin).toBeCloseTo(expected.ymin, 2);
  expect(actual.xmax).toBeCloseTo(expected.xmax, 2);
  expect(actual.ymax).toBeCloseTo(expected.ymax, 2);
};

describe("groundMotion", () => {
  it("predicts a closing vehicle's box, which grows faster the nearer it gets", () => {
    // Closing from depth 10 at 2 a second: the box doubles between 1 s and 3.5 s.
    const closing = (seconds: number) => boxAt(10 - 2 * seconds);
    const motion = follow(closing, 1_000, 2_000);
    const predicted = motionBox(motion, 3_500);
    expectBoxClose(predicted, closing(3.5));
    // Carrying the last second's growth on in the image would fall well short.
    const linearHeight = 1 / 6 + 1.5 * (1 / 6 - 1 / 8);
    expect(predicted.ymax - predicted.ymin).toBeGreaterThan(linearHeight * 1.2);
  });

  it("predicts a vehicle crossing at a steady depth", () => {
    const crossing = (seconds: number) => boxAt(5, -1 + 0.5 * seconds);
    const motion = follow(crossing, 1_000, 2_000);
    expectBoxClose(motionBox(motion, 3_000), crossing(3));
  });

  it("holds a parked vehicle still through a fast detector's box jitter", () => {
    // A pixel or so of jitter, alternating, every 20 ms.
    const jittering = (seconds: number) => {
      const still = boxAt(8);
      const nudge = Math.round(seconds * 50) % 2 === 0 ? 0.004 : -0.004;
      return { ...still, ymin: still.ymin + nudge, xmin: still.xmin - nudge };
    };
    const motion = follow(jittering, 20, 1_000);
    // A second on, it has not wandered off the vehicle. Reading that jitter
    // as speed would have carried it most of the frame away.
    const predicted = motionBox(motion, 2_000);
    const still = boxAt(8);
    expect(Math.abs(predicted.xmin - still.xmin)).toBeLessThan(0.02);
    expect(Math.abs(predicted.ymin - still.ymin)).toBeLessThan(0.02);
  });

  it("believes a distant vehicle's range less than a near one's", () => {
    /** Share of a one-pixel misread of the box height the estimate takes on. */
    const taken = (depth: number) => {
      const motion = follow(() => boxAt(depth), 20, 1_000);
      const still = boxAt(depth);
      const misread = { ...still, ymax: still.ymax + 0.004 };
      const measured = 1 / (misread.ymax - misread.ymin);
      const after = observeMotion(motion, misread, 1_020, config);
      return (after.depth.value - depth) / (measured - depth);
    };
    expect(taken(30)).toBeLessThan(taken(3));
    expect(taken(30)).toBeGreaterThan(0);
  });

  it("clamps a box extrapolated through the camera instead of inverting it", () => {
    const motion = follow((seconds) => boxAt(4 - 3 * seconds), 500, 1_000);
    const box = motionBox(motion, 5_000);
    expect(box.ymax).toBeGreaterThan(box.ymin);
    expect(box.xmax).toBeGreaterThan(box.xmin);
  });
});
