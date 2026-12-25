import { describe, expect, it } from "vitest";
import type { RawDetection } from "@/types";
import { compareFrame, pairDetections, summarizeMatch } from ".";
import type { PathOutput } from ".";

const THRESHOLD = 0.65;
const INPUT = 512;
const options = { threshold: THRESHOLD, inputSize: INPUT };

const det = (
  score: number,
  [xmin, ymin, xmax, ymax]: [number, number, number, number] = [
    0.2, 0.2, 0.4, 0.4,
  ],
  label = "police",
): RawDetection => ({ label, score, box: { xmin, ymin, xmax, ymax } });

/** A path output; raw arrays default to empty since most cases ignore them. */
const output = (
  all: RawDetection[],
  dets: number[] = [],
  labels: number[] = [],
): PathOutput => ({
  all,
  dets: new Float32Array(dets),
  labels: new Float32Array(labels),
});

const px = (pixels: number) => pixels / INPUT;

describe("pairDetections", () => {
  it("pairs each box with its best overlap, not the first acceptable one", () => {
    const a = [
      det(0.9, [0.2, 0.2, 0.4, 0.4]),
      det(0.8, [0.22, 0.2, 0.42, 0.4]),
    ];
    // Reversed order on the other side: a first-come pairing would cross them.
    const b = [
      det(0.8, [0.22, 0.2, 0.42, 0.4]),
      det(0.9, [0.2, 0.2, 0.4, 0.4]),
    ];
    expect(pairDetections(a, b)).toEqual(
      expect.arrayContaining([
        { ia: 0, ib: 1 },
        { ia: 1, ib: 0 },
      ]),
    );
  });

  it("does not pair boxes that barely touch or carry different labels", () => {
    expect(
      pairDetections(
        [det(0.9, [0.1, 0.1, 0.2, 0.2])],
        [det(0.9, [0.19, 0.19, 0.3, 0.3])],
      ),
    ).toEqual([]);
    expect(
      pairDetections([det(0.9)], [det(0.9, undefined, "vehicle")]),
    ).toEqual([]);
  });
});

describe("compareFrame", () => {
  it("passes identical outputs and reports zero differences", () => {
    const side = output(
      [det(0.9), det(0.3, [0.6, 0.6, 0.8, 0.8])],
      [1, 2],
      [3],
    );
    const result = compareFrame(side, side, options);
    expect(result.ok).toBe(true);
    expect(result.app).toMatchObject({ countA: 1, countB: 1, matched: 1 });
    expect(result.audit.matched).toBe(2);
    expect(result.raw).toEqual({ detsMaxAbs: 0, scoresMaxAbs: 0 });
    expect(result.top.maxDiff).toBe(0);
  });

  it("passes a detection whose score and box moved within tolerance", () => {
    const result = compareFrame(
      output([det(0.9)]),
      output([det(0.905, [0.2 + px(0.5), 0.2, 0.4, 0.4])]),
      options,
    );
    expect(result.ok).toBe(true);
    expect(result.app.maxScoreDiff).toBeCloseTo(0.005);
    expect(result.app.maxCornerPx).toBeCloseTo(0.5);
  });

  it("fails when a matched detection's score moved past tolerance", () => {
    const result = compareFrame(
      output([det(0.9)]),
      output([det(0.88)]),
      options,
    );
    expect(result.ok).toBe(false);
    // One pair, reported once rather than once from each side.
    expect(result.reasons).toHaveLength(1);
    expect(result.severity).toBeCloseTo(2);
  });

  it("fails when a box corner moved more than a pixel", () => {
    const result = compareFrame(
      output([det(0.9)]),
      output([det(0.9, [0.2 + px(1.5), 0.2, 0.4, 0.4])]),
      options,
    );
    expect(result.ok).toBe(false);
    expect(result.app.maxCornerPx).toBeCloseTo(1.5);
  });

  it("passes a detection that straddles the threshold by less than tolerance", () => {
    const result = compareFrame(
      output([det(0.655)]),
      output([det(0.648)]),
      options,
    );
    expect(result.ok).toBe(true);
    // At the app threshold only one side has it; the verdict looks deeper.
    expect(result.app).toMatchObject({ countA: 1, countB: 0, unmatchedA: 1 });
  });

  it("fails a detection only one path found, from either side", () => {
    const empty = output([]);
    const found = output([det(0.8)]);
    expect(compareFrame(found, empty, options).ok).toBe(false);
    expect(compareFrame(empty, found, options).ok).toBe(false);
  });

  it("fails a one-sided detection even right at the threshold", () => {
    // Within tolerance of the line, but the other side has nothing near it:
    // that is a 0.65 swing in score, not a rounding difference.
    expect(compareFrame(output([det(0.652)]), output([]), options).ok).toBe(
      false,
    );
  });

  it("fails when the class of a detection changed", () => {
    const result = compareFrame(
      output([det(0.9)]),
      output([det(0.9, undefined, "vehicle")]),
      options,
    );
    expect(result.ok).toBe(false);
    expect(result.reasons).toHaveLength(2);
  });

  it("ignores differences that stay below the threshold on both sides", () => {
    const result = compareFrame(
      output([det(0.3)]),
      output([det(0.5)]),
      options,
    );
    expect(result.ok).toBe(true);
    expect(result.audit.maxScoreDiff).toBeCloseTo(0.2);
  });

  it("keeps slot order out of the verdict", () => {
    // The same two detections in swapped query slots, as a top-k tie produces.
    const first = det(0.9, [0.1, 0.1, 0.3, 0.3]);
    const second = det(0.8, [0.6, 0.6, 0.9, 0.9]);
    const result = compareFrame(
      output([first, second], [0.2, 0.2, 0.2, 0.2, 0.75, 0.75, 0.3, 0.3]),
      output([second, first], [0.75, 0.75, 0.3, 0.3, 0.2, 0.2, 0.2, 0.2]),
      options,
    );
    expect(result.ok).toBe(true);
    expect(result.raw.detsMaxAbs).toBeCloseTo(0.55);
    expect(result.top.maxDiff).toBe(0);
  });

  it("compares raw scores through the sigmoid, and top scores by rank", () => {
    const result = compareFrame(
      output([det(0.04), det(0.01)], [], [0, -20]),
      output([det(0.01), det(0.02)], [], [20, -20]),
      options,
    );
    expect(result.raw.scoresMaxAbs).toBeCloseTo(0.5);
    // Sorted: [0.04, 0.01] against [0.02, 0.01].
    expect(result.top.maxDiff).toBeCloseTo(0.02);
  });

  it("reports raw outputs of different sizes as infinitely different", () => {
    const result = compareFrame(
      output([], [1, 2, 3, 4]),
      output([], [1, 2, 3, 4, 5, 6, 7, 8]),
      options,
    );
    expect(result.raw.detsMaxAbs).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("summarizeMatch", () => {
  const good = compareFrame(output([det(0.9)]), output([det(0.9)]), options);
  const bad = compareFrame(output([det(0.9)]), output([det(0.7)]), options);
  const worse = compareFrame(output([det(0.9)]), output([]), options);

  it("matches only when every frame passed", () => {
    expect(summarizeMatch([good, good]).verdict).toBe("MATCH");
    expect(summarizeMatch([good, bad]).verdict).toBe("MISMATCH");
  });

  it("does not call zero frames a match", () => {
    expect(summarizeMatch([]).verdict).toBe("MISMATCH");
  });

  it("points at the frame furthest from matching", () => {
    const summary = summarizeMatch([good, bad, worse, bad]);
    expect(summary.worstFrame).toBe(2);
    expect(summary.failedFrames).toBe(3);
    expect(summary.worst).toBe(worse);
  });

  it("counts compared detections so an empty-scene match can be told apart", () => {
    const blank = compareFrame(output([det(0.1)]), output([det(0.1)]), options);
    expect(summarizeMatch([blank]).detectionsCompared).toBe(0);
    expect(summarizeMatch([blank, good]).detectionsCompared).toBe(1);
  });
});
