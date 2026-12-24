import type { Size } from "@/lib/detection";
import type { Detection } from "@/types";

/** One scanned frame that held a detection, as the engine hands it over. */
export type DetectionCapture = {
  /** The whole frame the boxes are normalized against, JPEG-encoded. */
  image: Blob;
  frame: Size;
  /** Crop factor the frame was scanned at. */
  zoom: number;
  /** The confidence floor the detections cleared. */
  confidenceThreshold: number;
  /** How the running model is reported, never a pasted URL. */
  model: string;
  detections: readonly Detection[];
};

/**
 * The labels file saved beside each image. Boxes are 0-1 fractions of the
 * image, top-left origin, which converts to any training format without
 * knowing the pixel size.
 */
export type SavedDetectionLabels = {
  image: string;
  /** Epoch milliseconds of the save. */
  capturedAt: number;
  width: number;
  height: number;
  zoom: number;
  confidenceThreshold: number;
  model: string;
  detections: {
    label: string;
    /** The checkpoint's own class name, where `label` is a fold of it. */
    rawLabel?: string;
    score: number;
    box: { xmin: number; ymin: number; xmax: number; ymax: number };
  }[];
};

export type DetectionSaver = {
  /**
   * Whether enough time has passed for another save. The engine reads it per
   * capture, so the frame is only encoded on scans that could be saved.
   */
  due: () => boolean;
  /** Save a capture, unless one was saved too recently. */
  save: (capture: DetectionCapture) => void;
};
