import type { Detection } from "@/types";

/** One scanned frame that held a detection, as the engine hands it over. */
export type DetectionCapture = {
  /** The whole frame the boxes are normalized against, JPEG-encoded. */
  image: Blob;
  /** Crop factor the frame was scanned at. */
  zoom: number;
  /** The confidence floor the detections cleared. */
  confidenceThreshold: number;
  /** How the running model is reported, never a pasted URL. */
  model: string;
  detections: readonly Detection[];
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
