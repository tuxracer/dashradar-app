import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DETECTION_SAVE_MIN_INTERVAL_MS } from "./consts";
import { buildSavedLabels, createDetectionSaver, savedFileStem } from "./index";
import type { DetectionCapture } from "./types";

const capture = (
  detections: DetectionCapture["detections"] = [
    {
      label: "police",
      score: 0.8,
      box: { xmin: 0.1, ymin: 0.2, xmax: 0.3, ymax: 0.4 },
    },
  ],
): DetectionCapture => ({
  image: new Blob(["jpeg"], { type: "image/jpeg" }),
  frame: { width: 1280, height: 720 },
  zoom: 1,
  confidenceThreshold: 0.7,
  model: "test-model",
  detections,
});

describe("createDetectionSaver", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const saver = () => {
    const download = vi.fn<(blob: Blob, name: string) => void>();
    return { ...createDetectionSaver({ download }), download };
  };

  it("saves an image and a labels file that names it", async () => {
    const { save, download } = saver();
    const taken = capture();
    save(taken);
    expect(download).toHaveBeenCalledTimes(2);
    const [[image, imageName], [labels, labelsName]] = download.mock.calls;
    expect(image).toBe(taken.image);
    // One stem for both files is what lets them be paired up again later.
    expect(labelsName).toBe(imageName.replace(/\.jpg$/, ".json"));
    expect(JSON.parse(await labels.text())).toMatchObject({
      image: imageName,
      width: 1280,
      height: 720,
      detections: [{ label: "police", score: 0.8 }],
    });
  });

  it("drops captures that arrive before the interval has passed", () => {
    const { save, due, download } = saver();
    expect(due()).toBe(true);
    save(capture());
    expect(due()).toBe(false);
    vi.advanceTimersByTime(DETECTION_SAVE_MIN_INTERVAL_MS - 1);
    save(capture());
    expect(download).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(due()).toBe(true);
    save(capture());
    expect(download).toHaveBeenCalledTimes(4);
  });

  it("neither saves nor starts the interval for a frame with no detections", () => {
    const { save, due, download } = saver();
    save(capture([]));
    expect(download).not.toHaveBeenCalled();
    expect(due()).toBe(true);
  });
});

describe("buildSavedLabels", () => {
  it("leaves out the session-only fields a tracked detection carries", () => {
    const tracked = {
      label: "vehicle",
      rawLabel: "truck",
      score: 0.9,
      box: { xmin: 0, ymin: 0, xmax: 1, ymax: 1 },
      id: "abc",
      color: "red",
    };
    const { detections } = buildSavedLabels(capture([tracked]), "a.jpg", 0);
    expect(detections).toEqual([
      {
        label: "vehicle",
        rawLabel: "truck",
        score: 0.9,
        box: { xmin: 0, ymin: 0, xmax: 1, ymax: 1 },
      },
    ]);
  });
});

describe("savedFileStem", () => {
  it("zero-pads local time so names sort in the order they were taken", () => {
    const early = savedFileStem(new Date(2026, 0, 5, 9, 3, 7, 4));
    const late = savedFileStem(new Date(2026, 10, 5, 9, 3, 7, 4));
    expect(early).toMatch(/-20260105-090307-004$/);
    expect(early < late).toBe(true);
  });
});
