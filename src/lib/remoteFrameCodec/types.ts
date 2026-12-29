import type { SceneSignature } from "@/lib/sceneChange";
import type { NormalizedBox } from "@/types";
import type { WorkerRequest } from "@/workers/detection/types";

export type DetectRequest = Extract<WorkerRequest, { type: "detect" }>;

/** One frame's model input, read once and encoded only if it is worth sending. */
export type ModelInput = {
  /** What the scene-change gate compares, taken from the pixels to be sent. */
  signature: SceneSignature;
  /** Where the pixels came from: the camera frame's own format, or "canvas". */
  readFrom: string;
  /** For a camera read: copying the frame out, then shrinking and converting it. */
  copyMs?: number;
  convertMs?: number;
  encode: () => Promise<Blob>;
};

/**
 * The canvas work a remote scan needs on this device. Behind an interface
 * because none of it can run in jsdom.
 */
export type FrameCodec = {
  /** The element the camera plays in, whose frames can be read directly. */
  setVideo: (video: HTMLVideoElement | undefined) => void;
  /** Draw the square the model reads, exactly as the worker's preprocess would. */
  readInput: (request: DetectRequest) => Promise<ModelInput>;
  /** The contact card's cutout of one box, from a whole frame. */
  cutCrop: (
    frame: ImageBitmap,
    box: NormalizedBox,
  ) => Promise<ImageBitmap | undefined>;
  /** A whole frame as a JPEG, for the detection saver. */
  encodeFrame: (frame: ImageBitmap) => Promise<Blob | undefined>;
};
