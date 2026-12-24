import {
  DETECTION_SAVE_MIN_INTERVAL_MS,
  DOWNLOAD_URL_LIFETIME_MS,
  SAVED_FILE_PREFIX,
} from "./consts";
import type {
  DetectionCapture,
  DetectionSaver,
  SavedDetectionLabels,
} from "./types";

export * from "./consts";
export * from "./types";

const pad = (value: number, length = 2) => String(value).padStart(length, "0");

/**
 * The shared name of one capture's two files, from the local time it was taken:
 * sortable, and unique because saves are seconds apart.
 */
export const savedFileStem = (at: Date): string =>
  `${SAVED_FILE_PREFIX}-${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}` +
  `-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}` +
  `-${pad(at.getMilliseconds(), 3)}`;

/** The labels file for a capture, naming the image it describes. */
export const buildSavedLabels = (
  capture: DetectionCapture,
  image: string,
  capturedAt: number,
): SavedDetectionLabels => ({
  image,
  capturedAt,
  width: capture.frame.width,
  height: capture.frame.height,
  zoom: capture.zoom,
  confidenceThreshold: capture.confidenceThreshold,
  model: capture.model,
  // Picked field by field: a detection also carries a tracker id and a display
  // color, neither of which means anything outside the session.
  detections: capture.detections.map(({ label, rawLabel, score, box }) => ({
    label,
    ...(rawLabel === undefined ? {} : { rawLabel }),
    score,
    box: { xmin: box.xmin, ymin: box.ymin, xmax: box.xmax, ymax: box.ymax },
  })),
});

/** Hand a blob to the browser's download manager under a file name. */
const downloadBlob = (blob: Blob, name: string): void => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, DOWNLOAD_URL_LIFETIME_MS);
};

/**
 * Saves detection frames as downloads, an image and a labels file per capture,
 * no more often than DETECTION_SAVE_MIN_INTERVAL_MS. Nothing is uploaded: the
 * files go to the device's own downloads folder.
 */
export const createDetectionSaver = ({
  download = downloadBlob,
}: {
  /** Test seam: defaults to a real browser download. */
  download?: (blob: Blob, name: string) => void;
} = {}): DetectionSaver => {
  let lastSavedAt: number | undefined;
  const due = () =>
    lastSavedAt === undefined ||
    performance.now() - lastSavedAt >= DETECTION_SAVE_MIN_INTERVAL_MS;
  return {
    due,
    save: (capture) => {
      if (!due() || capture.detections.length === 0) {
        return;
      }
      lastSavedAt = performance.now();
      const now = new Date();
      const stem = savedFileStem(now);
      const image = `${stem}.jpg`;
      download(capture.image, image);
      download(
        new Blob(
          [JSON.stringify(buildSavedLabels(capture, image, now.getTime()))],
          { type: "application/json" },
        ),
        `${stem}.json`,
      );
    },
  };
};
