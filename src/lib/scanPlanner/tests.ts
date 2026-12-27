import { describe, expect, it } from "vitest";
import { centeredView, sweepView, sweepViews } from "@/lib/scanPlanner";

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
