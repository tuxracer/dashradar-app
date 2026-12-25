import { describe, expect, it } from "vitest";
import { percentile, summarize } from ".";

describe("percentile", () => {
  it("interpolates between ranks", () => {
    expect(percentile([10, 20, 30, 40], 0.5)).toBe(25);
    expect(percentile([10, 20, 30, 40, 50], 0.1)).toBeCloseTo(14);
  });

  it("returns the only value for a single sample", () => {
    expect(percentile([7], 0.9)).toBe(7);
  });
});

describe("summarize", () => {
  it("sorts before ranking and leaves the input alone", () => {
    const values = [300, 100, 200];
    const summary = summarize(values);
    expect(summary).toMatchObject({ median: 200, min: 100, max: 300, n: 3 });
    expect(values).toEqual([300, 100, 200]);
  });

  it("is not dragged by one stalled scan the way a mean would be", () => {
    expect(summarize([100, 101, 99, 100, 5_000]).median).toBe(100);
  });

  it("reports an empty set as having no values rather than zero", () => {
    const summary = summarize([]);
    expect(summary.n).toBe(0);
    expect(summary.median).toBeNaN();
  });
});
