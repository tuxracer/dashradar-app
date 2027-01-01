import type { Detection } from "@/types";
import type { FramePoint } from "@/workers/detection/inference";

/**
 * Why a frame was saved: the detector found something in it, someone tapped
 * the screen because it should have and did not, or a second look came back
 * with nothing strong enough to alert on.
 */
export type CaptureTrigger = "detection" | "manual" | "rejected";

/** The kinds the detector saves on its own, which are spaced apart. */
export type SpacedTrigger = Exclude<CaptureTrigger, "manual">;

/** One frame to save, with what the detector made of it. */
export type DetectionCapture = {
  trigger: CaptureTrigger;
  /** The whole frame the boxes are normalized against, JPEG-encoded. */
  image: Blob;
  /** Where the scanned square was centered, when not the frame's middle. */
  center?: FramePoint;
  /** Edge of that square in frame pixels, when smaller than the short edge. */
  side?: number;
  /**
   * The confidence floor in force. A rejected look's detections are the ones
   * that fell short of it.
   */
  confidenceThreshold: number;
  /** How the running model is reported, never a pasted URL. */
  model: string;
  detections: readonly Detection[];
};

/** A capture as it is written out: the JPEG with its metadata, and its name. */
export type SavedCapture = {
  capture: DetectionCapture;
  /** The frame with the XMP packet embedded. */
  image: Blob;
  name: string;
};

export type DetectionSaver = {
  /**
   * Whether enough time has passed for another save of this kind. The engine
   * reads it per capture, so the frame is only encoded on scans that could be
   * saved. Each kind keeps its own clock, so a rejected look never holds back
   * the next detection.
   */
  due: (trigger?: SpacedTrigger) => boolean;
  /**
   * Save a capture, unless one of its kind was saved too recently. A detection
   * with nothing detected is not saved. A rejected look is, since finding
   * nothing is what it is.
   */
  save: (capture: DetectionCapture) => void;
  /**
   * Save a capture whatever was saved before it and whether or not it holds a
   * detection, for a frame someone asked for by hand. Given the squares a
   * sweep reads, an uploader is offered the frame once per square, so the
   * whole view is covered whichever square the detector was on. A download is
   * always the one whole frame, which holds every square already.
   */
  saveNow: (capture: DetectionCapture, centers?: readonly FramePoint[]) => void;
};
