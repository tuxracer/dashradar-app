import { sortBy } from "remeda";
import type { DetectionWorkerLike } from "@/lib/detectionEngine";
import type { DetectionModel } from "@/lib/detectionModels";
import { createDetectionWorker } from "@/lib/detectionWorker";
import { sweepViews } from "@/lib/scanPlanner";
import type { NormalizedBox } from "@/types";
import { isWorkerResponse } from "@/workers/detection/types";
import { SAME_BOX_IOU } from "./consts";

export * from "./consts";

type Scored = { score: number; box: NormalizedBox };

const area = (box: NormalizedBox) =>
  Math.max(0, box.xmax - box.xmin) * Math.max(0, box.ymax - box.ymin);

const overlap = (a: NormalizedBox, b: NormalizedBox) => {
  const shared = area({
    xmin: Math.max(a.xmin, b.xmin),
    ymin: Math.max(a.ymin, b.ymin),
    xmax: Math.min(a.xmax, b.xmax),
    ymax: Math.min(a.ymax, b.ymax),
  });
  const joined = area(a) + area(b) - shared;
  return joined > 0 ? shared / joined : 0;
};

/**
 * One box per vehicle out of what several overlapping squares found, keeping
 * the higher-scoring of any two that cover the same thing, each held inside
 * the picture.
 */
export const mergeBoxes = (found: readonly Scored[]): NormalizedBox[] => {
  const kept: NormalizedBox[] = [];
  for (const { box } of sortBy(found, [({ score }) => score, "desc"])) {
    const inside = {
      xmin: Math.max(0, box.xmin),
      ymin: Math.max(0, box.ymin),
      xmax: Math.min(1, box.xmax),
      ymax: Math.min(1, box.ymax),
    };
    if (
      area(inside) > 0 &&
      kept.every((held) => overlap(held, inside) < SAME_BOX_IOU)
    ) {
      kept.push(inside);
    }
  }
  return kept;
};

export type ScanPictureOptions = {
  model: DetectionModel;
  confidenceThreshold: number;
  /** Ends the scan early; whatever it had found is thrown away. */
  signal?: AbortSignal;
  /** Test seam: defaults to the real detection worker. */
  createWorker?: () => DetectionWorkerLike;
};

/**
 * Runs the detector once over a picture that did not come from the camera and
 * resolves to what it found, as fractions of the whole picture. Read the way a
 * camera frame is, one full-height square at a time along the long edge. It
 * uses a worker of its own, ended however this settles, so the frame pump
 * never sees a frame it did not send. Never rejects: a model that will not
 * load, or a picture that will not decode, is simply nothing found.
 */
export const scanPicture = async (
  image: Blob,
  {
    model,
    confidenceThreshold,
    signal,
    createWorker = createDetectionWorker,
  }: ScanPictureOptions,
): Promise<NormalizedBox[]> => {
  const picture = await createImageBitmap(image).catch(() => undefined);
  if (!picture || signal?.aborted) {
    picture?.close();
    return [];
  }
  const views = sweepViews({ width: picture.width, height: picture.height });
  const worker = createWorker();
  return new Promise((resolve) => {
    const found: Scored[] = [];
    let turn = 0;
    let settled = false;
    const settle = (boxes: NormalizedBox[]) => {
      if (settled) {
        return;
      }
      settled = true;
      worker.terminate();
      picture.close();
      signal?.removeEventListener("abort", onAbort);
      resolve(boxes);
    };
    const onAbort = () => {
      settle([]);
    };
    signal?.addEventListener("abort", onAbort);

    /** Hands the worker its own copy of the picture for the next square. */
    const scanNext = async () => {
      const view = views.at(turn);
      if (!view) {
        settle(mergeBoxes(found));
        return;
      }
      const frame = await createImageBitmap(picture).catch(() => undefined);
      // Settled while the copy was made: it has no worker to go to.
      if (!frame || settled) {
        frame?.close();
        settle(mergeBoxes(found));
        return;
      }
      worker.postMessage(
        {
          type: "detect",
          frame,
          includeCrop: false,
          includeFrame: false,
          center: view.center,
          confidenceThreshold,
          // A picture has no last scan to have changed from.
          forceScan: true,
        },
        [frame],
      );
    };

    worker.onmessage = (event) => {
      const response: unknown = event.data;
      if (settled || !isWorkerResponse(response)) {
        return;
      }
      if (response.type === "ready") {
        void scanNext();
      }
      if (response.type === "detections") {
        found.push(...response.detections);
        turn += 1;
        void scanNext();
      }
      if (response.type === "worker-error") {
        settle(mergeBoxes(found));
      }
    };
    worker.onerror = () => {
      settle(mergeBoxes(found));
    };
    worker.postMessage({ type: "load", model });
  });
};
