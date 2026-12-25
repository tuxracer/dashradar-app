import { describe, expect, it } from "vitest";
import { pacedStats } from ".";
import type { ScanTiming } from ".";

const scans = (roundTripMs: number, inferenceMs: number): ScanTiming[] =>
  Array.from({ length: 5 }, () => ({
    roundTripMs,
    inferenceMs,
    captureMs: 1,
    preprocessMs: 20,
    decodeMs: 0,
  }));

describe("pacedStats", () => {
  // The two worked figures the 300 ms target was set against.
  it("puts a 590 ms round trip at 46.6 scans a minute and 45.9% busy", () => {
    const stats = pacedStats(scans(590, 550));
    expect(stats.scansPerMinute).toBeCloseTo(46.6, 1);
    expect(stats.busyShare).toBeCloseTo(0.459, 3);
  });

  it("puts a 300 ms round trip on the one second floor: 60 a minute, 30% busy", () => {
    const stats = pacedStats(scans(300, 270));
    expect(stats.scansPerMinute).toBeCloseTo(60);
    expect(stats.busyShare).toBeCloseTo(0.3);
    expect(stats.inferenceShare).toBeCloseTo(0.27);
  });
});
