// @vitest-environment node
import { describe, expect, it } from "vitest";
import { centeredView } from "@/lib/scanPlanner";
import type { DriveSimulation, TimelineEntry } from "../simulateDrive";
import { isDriveLabels, scoreClip, summarizeArm } from ".";

/** A signal the meter shows as a contact without closing the brackets. */
const CONTACT = 0.3;
const ALERT = 1;

const entry = (atSec: number, signal: number): TimelineEntry => ({
  atSec,
  capturedAtSec: atSec - 0.5,
  view: centeredView(),
  ran: true,
  signal,
  topScore: signal,
});

/** A drive scanned once a second, silent except at the given times. */
const drive = (
  durationSec: number,
  signals: Record<number, number>,
): DriveSimulation => ({
  durationSec,
  timeline: Array.from({ length: durationSec }, (_, second) =>
    entry(second + 1, signals[second + 1] ?? 0),
  ),
  modelRuns: durationSec,
  skips: 0,
  busyMs: durationSec * 500,
  busyShare: 0.5,
});

describe("scoreClip", () => {
  it("measures warning from the first contact inside the pass window", () => {
    const score = scoreClip(
      { file: "a.mp4", passes: [{ passedAtSec: 40, visibleFromSec: 30 }] },
      drive(60, { 34: CONTACT, 35: CONTACT, 38: ALERT }),
    );
    expect(score.passes[0].warningSec).toBe(6);
    expect(score.passes[0].alertWarningSec).toBe(2);
    expect(score.falseEpisodes).toBe(0);
  });

  it("does not credit a contact from before the vehicle was visible", () => {
    const score = scoreClip(
      { file: "a.mp4", passes: [{ passedAtSec: 40, visibleFromSec: 30 }] },
      drive(60, { 10: CONTACT, 39: CONTACT }),
    );
    expect(score.passes[0].warningSec).toBe(1);
    expect(score.falseEpisodes).toBe(1);
  });

  it("opens the window thirty seconds before the pass when no label says", () => {
    const score = scoreClip(
      { file: "a.mp4", passes: [{ passedAtSec: 50 }] },
      drive(60, { 19: CONTACT, 21: CONTACT }),
    );
    expect(score.passes[0].windowStartSec).toBe(20);
    expect(score.passes[0].warningSec).toBe(29);
  });

  it("reports a pass with no contact in its window as missed", () => {
    const score = scoreClip(
      { file: "a.mp4", passes: [{ passedAtSec: 40, visibleFromSec: 30 }] },
      drive(60, { 45: CONTACT }),
    );
    expect(score.passes[0].warningSec).toBeUndefined();
    expect(score.falseEpisodes).toBe(1);
  });

  it("merges contacts under five seconds apart into one false episode", () => {
    const score = scoreClip(
      { file: "quiet.mp4" },
      drive(60, { 10: CONTACT, 14: CONTACT, 19: CONTACT, 40: CONTACT }),
    );
    // 10 and 14 merge; 19 is a full five seconds on, so it stands alone.
    expect(score.falseEpisodes).toBe(3);
  });

  it("does not charge the tail of a real pass as a false alarm", () => {
    const score = scoreClip(
      { file: "a.mp4", passes: [{ passedAtSec: 40, visibleFromSec: 30 }] },
      drive(60, { 38: CONTACT, 40: CONTACT, 42: CONTACT, 44: CONTACT }),
    );
    expect(score.falseEpisodes).toBe(0);
  });
});

describe("summarizeArm", () => {
  it("counts a miss as zero seconds in the headline median", () => {
    const labels = (passedAtSec: number) => ({
      file: "a.mp4",
      passes: [{ passedAtSec, visibleFromSec: passedAtSec - 10 }],
    });
    const summary = summarizeArm([
      scoreClip(labels(40), drive(60, { 34: CONTACT })),
      scoreClip(labels(40), drive(60, { 36: CONTACT })),
      scoreClip(labels(40), drive(60, {})),
    ]);
    expect(summary.passes).toBe(3);
    expect(summary.missed).toBe(1);
    expect(summary.medianWarningSec).toBe(4);
    expect(summary.medianCaughtWarningSec).toBe(5);
  });

  it("rates false episodes per hour of footage and pools the busy share", () => {
    const summary = summarizeArm([
      scoreClip({ file: "a.mp4" }, drive(900, { 100: CONTACT })),
      scoreClip({ file: "b.mp4" }, drive(900, { 100: CONTACT, 500: ALERT })),
    ]);
    expect(summary.hours).toBe(0.5);
    expect(summary.falseEpisodesPerHour).toBe(6);
    expect(summary.busyShare).toBeCloseTo(0.5);
    expect(summary.medianWarningSec).toBeUndefined();
  });
});

describe("isDriveLabels", () => {
  it("accepts a clip with no passes listed", () => {
    expect(isDriveLabels({ clips: [{ file: "quiet.mp4" }] })).toBe(true);
  });

  it("rejects a pass without a time", () => {
    expect(
      isDriveLabels({
        clips: [{ file: "a.mp4", passes: [{ visibleFromSec: 3 }] }],
      }),
    ).toBe(false);
    expect(isDriveLabels({ clips: [{ passes: [] }] })).toBe(false);
  });
});
