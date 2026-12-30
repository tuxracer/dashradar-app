import { DEFAULT_MOTION_CONFIG, startMotion } from "@/lib/groundMotion";
import { describe, expect, it, vi } from "vitest";
import { FAINT_THRESHOLD } from "@/lib/detection";
import { processDetectionResult } from "@/lib/processDetectionResult";
import type { Detection, RawDetection } from "@/types";

/** Fake bitmap; the function only carries or discards it, never draws it. */
const bitmap = () => ({ close: vi.fn() }) as unknown as ImageBitmap;

/** Pass-through identity fake: each detection keeps its index as its id. */
const identity = (detections: Detection[]) => {
  const identified = detections.map((detection, index) => ({
    ...detection,
    id: `det-${index}`,
    color: `color-${index}`,
  }));
  return {
    detections: identified,
    tracks: identified.map((detection) => ({
      ...detection,
      lastSeenAt: 0,
      strongAt: 0,
      bornAt: 0,
      truncated: false,
      motion: startMotion(detection.box, 0, DEFAULT_MOTION_CONFIG),
      missed: false,
    })),
  };
};

const police = (
  score: number,
  box = { xmin: 0.15, ymin: 0.4, xmax: 0.25, ymax: 0.6 },
): RawDetection => ({ label: "police", score, box });

describe("processDetectionResult", () => {
  const faintOf = (scores: number[], confidenceThreshold = 0.85) =>
    processDetectionResult({
      detections: scores.map((score) => police(score)),
      crop: undefined,
      confidenceThreshold,
      identifyDetections: identity,
      includeContact: false,
      at: 0,
    }).hud;

  it("reports a faint sighting for a score short of the threshold", () => {
    const hud = faintOf([(FAINT_THRESHOLD + 0.85) / 2]);
    expect(hud.faint).toBe(true);
    // Faint only: it must not reach the meter as a detection.
    expect(hud.top).toBeUndefined();
  });

  it("hands the tracker what scored under the threshold, apart from the rest", () => {
    const seen: { strong: number[]; weak: number[] }[] = [];
    processDetectionResult({
      detections: [
        police(0.9),
        police(0.5, { xmin: 0.6, ymin: 0.4, xmax: 0.7, ymax: 0.6 }),
        police(0.05, { xmin: 0.8, ymin: 0.4, xmax: 0.9, ymax: 0.6 }),
      ],
      crop: undefined,
      confidenceThreshold: 0.85,
      identifyDetections: (detections, weak) => {
        seen.push({
          strong: detections.map((d) => d.score),
          weak: weak.map((d) => d.score),
        });
        return identity(detections);
      },
      includeContact: false,
      at: 0,
    });
    expect(seen).toEqual([{ strong: [0.9], weak: [0.5] }]);
  });

  it("reports nothing faint for an empty frame or one of stray low scores", () => {
    expect(faintOf([]).faint).toBe(false);
    expect(faintOf([FAINT_THRESHOLD / 2]).faint).toBe(false);
  });

  it("does not ask for a fainter score than a threshold set below the faint floor", () => {
    const threshold = FAINT_THRESHOLD / 2;
    expect(faintOf([threshold * 0.9], threshold).faint).toBe(false);
  });

  it("filters detections below the threshold and builds the HUD from the tracked set", () => {
    const result = processDetectionResult({
      detections: [police(0.9), police(0.3)],
      crop: undefined,
      confidenceThreshold: 0.5,
      identifyDetections: identity,
      includeContact: true,
      at: 0,
    });
    expect(result.detections).toHaveLength(1);
    expect(result.hud.top?.score).toBe(0.9);
    expect(result.contact).toBeUndefined();
    expect(result.discardedCrop).toBeUndefined();
  });

  it("hands the HUD the tracker's output, not the raw frame's", () => {
    const coasted = identity([police(0.8)]).tracks;
    const result = processDetectionResult({
      detections: [],
      crop: undefined,
      confidenceThreshold: 0.5,
      // A coasting tracker legitimately returns a held track for an empty
      // frame; the HUD must read that, while `detections` stays per-frame.
      identifyDetections: () => ({ detections: [], tracks: coasted }),
      includeContact: true,
      at: 0,
    });
    expect(result.detections).toHaveLength(0);
    expect(result.hud.top?.score).toBe(0.8);
  });

  it("builds a contact from a valid crop, with the remapped signal and heading", () => {
    // Halfway up the band above the threshold this result is filtered at.
    const midBand = 0.5 + (1 - 0.5) / 2;
    const image = bitmap();
    const result = processDetectionResult({
      detections: [police(midBand)],
      crop: { image, detectionIndex: 0 },
      confidenceThreshold: 0.5,
      identifyDetections: identity,
      includeContact: true,
      at: 42,
    });
    expect(result.contact).toMatchObject({
      image,
      score: midBand,
      direction: "left",
      at: 42,
    });
    // Approximate because midBand is built by dividing the band the floor
    // leaves, so the round trip through the remap lands a few ulps off exact.
    expect(result.contact?.signal).toBeCloseTo(0.5);
    expect(result.discardedCrop).toBeUndefined();
  });

  it("discards a crop of the driver's own hood", () => {
    const image = bitmap();
    const result = processDetectionResult({
      detections: [
        {
          label: "car",
          score: 0.9,
          box: { xmin: 0.05, ymin: 0.7, xmax: 0.95, ymax: 1 },
        },
      ],
      crop: { image, detectionIndex: 0 },
      confidenceThreshold: 0.5,
      scanRegion: { xmin: 0, ymin: 0, xmax: 1, ymax: 1 },
      identifyDetections: identity,
      includeContact: true,
      at: 0,
    });
    expect(result.detections).toHaveLength(0);
    expect(result.contact).toBeUndefined();
    expect(result.discardedCrop).toBe(image);
  });

  it("discards a crop whose detection fails the confidence filter", () => {
    const image = bitmap();
    const result = processDetectionResult({
      detections: [police(0.3)],
      crop: { image, detectionIndex: 0 },
      confidenceThreshold: 0.5,
      identifyDetections: identity,
      includeContact: true,
      at: 0,
    });
    expect(result.contact).toBeUndefined();
    expect(result.discardedCrop).toBe(image);
  });

  it("discards a crop whose index points at no detection", () => {
    const image = bitmap();
    const result = processDetectionResult({
      detections: [police(0.9)],
      crop: { image, detectionIndex: 5 },
      confidenceThreshold: 0.5,
      identifyDetections: identity,
      includeContact: true,
      at: 0,
    });
    expect(result.contact).toBeUndefined();
    expect(result.discardedCrop).toBe(image);
  });

  it("discards a valid crop when no contact is wanted", () => {
    const image = bitmap();
    const result = processDetectionResult({
      detections: [police(0.9)],
      crop: { image, detectionIndex: 0 },
      confidenceThreshold: 0.5,
      identifyDetections: identity,
      includeContact: false,
      at: 0,
    });
    expect(result.contact).toBeUndefined();
    expect(result.discardedCrop).toBe(image);
  });
});
