import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DetectionWorkerLike } from "@/lib/detectionEngine";
import { DEFAULT_MODEL } from "@/lib/detectionModels";
import type { WorkerRequest } from "@/workers/detection/types";
import { mergeBoxes, scanPicture } from "./index";

const BOX = { xmin: 0.1, ymin: 0.1, xmax: 0.3, ymax: 0.3 };

describe("mergeBoxes", () => {
  it("keeps the higher-scoring of two boxes on the same vehicle", () => {
    const better = { xmin: 0.11, ymin: 0.1, xmax: 0.31, ymax: 0.3 };
    expect(
      mergeBoxes([
        { score: 0.6, box: BOX },
        { score: 0.9, box: better },
      ]),
    ).toEqual([better]);
  });

  it("keeps boxes on different vehicles", () => {
    expect(
      mergeBoxes([
        { score: 0.9, box: BOX },
        { score: 0.8, box: { xmin: 0.6, ymin: 0.6, xmax: 0.8, ymax: 0.8 } },
      ]),
    ).toHaveLength(2);
  });

  it("holds a box inside the picture and drops one wholly outside it", () => {
    expect(
      mergeBoxes([
        { score: 0.9, box: { xmin: -0.2, ymin: 0.1, xmax: 0.3, ymax: 1.4 } },
        { score: 0.8, box: { xmin: 1.1, ymin: 0.1, xmax: 1.3, ymax: 0.3 } },
      ]),
    ).toEqual([{ xmin: 0, ymin: 0.1, xmax: 0.3, ymax: 1 }]);
  });
});

/** A worker that answers a load with ready and each frame with `reply`. */
const fakeWorker = (reply: (request: WorkerRequest) => unknown) => {
  const requests: WorkerRequest[] = [];
  const worker: DetectionWorkerLike & { terminated: boolean } = {
    terminated: false,
    onmessage: null,
    onerror: null,
    terminate: () => {
      worker.terminated = true;
    },
    postMessage: (request) => {
      requests.push(request);
      queueMicrotask(() => {
        worker.onmessage?.({
          data: request.type === "load" ? { type: "ready" } : reply(request),
        } as MessageEvent);
      });
    },
  };
  return { worker, requests };
};

const detections = (score: number, box = BOX) => ({
  type: "detections",
  detections: [{ label: "police", score, box }],
  timing: { preprocessMs: 0, inferenceMs: 0, decodeMs: 0 },
});

const PICTURE = new Blob(["x"], { type: "image/png" });
const options = (worker: DetectionWorkerLike) => ({
  model: DEFAULT_MODEL,
  confidenceThreshold: 0.8,
  createWorker: () => worker,
});

describe("scanPicture", () => {
  beforeEach(() => {
    // A picture twice as wide as it is tall, which a sweep reads as two squares.
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 2_000, height: 1_000, close: () => {} })),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads every square of a wide picture and reports a vehicle once", async () => {
    const { worker, requests } = fakeWorker(() => detections(0.9));
    expect(await scanPicture(PICTURE, options(worker))).toEqual([BOX]);
    const scans = requests.filter(({ type }) => type === "detect");
    expect(scans).toHaveLength(2);
    expect(scans.every((scan) => "forceScan" in scan && scan.forceScan)).toBe(
      true,
    );
    expect(worker.terminated).toBe(true);
  });

  it("finds nothing, and ends the worker, when the model fails", async () => {
    const { worker } = fakeWorker(() => ({
      type: "worker-error",
      code: "INFERENCE_FAILED",
    }));
    expect(await scanPicture(PICTURE, options(worker))).toEqual([]);
    expect(worker.terminated).toBe(true);
  });

  it("ends the worker and finds nothing once aborted", async () => {
    // Never answers a frame, so the scan is still out when the abort lands.
    const { worker, requests } = fakeWorker(() => undefined);
    const abort = new AbortController();
    const scanned = scanPicture(PICTURE, {
      ...options(worker),
      signal: abort.signal,
    });
    await vi.waitFor(() => {
      expect(requests.some(({ type }) => type === "detect")).toBe(true);
    });
    abort.abort();
    expect(await scanned).toEqual([]);
    expect(worker.terminated).toBe(true);
  });
});
