import type { DetectionWorkerLike } from "@/lib/detectionEngine";

/**
 * Spawn the real detection worker. The one place its URL is written, so the
 * build emits one worker chunk however many callers there are.
 */
export const createDetectionWorker = (): DetectionWorkerLike =>
  new Worker(new URL("../../workers/detection/index.ts", import.meta.url), {
    type: "module",
  });
