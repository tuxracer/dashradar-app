import { isNumber, isPlainObject, isString } from "remeda";
import { REMOTE_FRAME_FORMATS } from "./consts";
import type { SceneSignature } from "@/lib/sceneChange";
import type { NormalizedBox } from "@/types";
import type { WorkerRequest } from "@/workers/detection/types";

/**
 * How a frame is encoded for the trip. jpeg: small and quick to encode. webp:
 * smaller, slower to encode. lossless: every pixel intact, several times
 * larger.
 */
export type RemoteFrameFormat = (typeof REMOTE_FRAME_FORMATS)[number];

export const isRemoteFrameFormat = (
  value: unknown,
): value is RemoteFrameFormat =>
  isString(value) && REMOTE_FRAME_FORMATS.some((format) => format === value);

export type DetectRequest = Extract<WorkerRequest, { type: "detect" }>;

/**
 * Where reading one frame's square went, to find what the step's time is
 * spent on. `probeMs` is a 16 pixel read made first: it is slow when the cost
 * is touching the frame at all, and quick when the cost grows with the pixels.
 */
export type ReadParts = {
  probeMs: number;
  drawMs: number;
  pixelsMs: number;
  checkMs: number;
};

export const isReadParts = (value: unknown): value is ReadParts =>
  isPlainObject(value) &&
  isNumber(value.probeMs) &&
  isNumber(value.drawMs) &&
  isNumber(value.pixelsMs) &&
  isNumber(value.checkMs);

/** One frame's model input, read once and encoded only if it is worth sending. */
export type ModelInput = {
  /** What the scene-change gate compares, taken from the pixels to be sent. */
  signature: SceneSignature;
  /** The format `encode` will use, fixed when the input was read. */
  format: RemoteFrameFormat;
  parts?: ReadParts;
  encode: () => Promise<Blob>;
};

/**
 * The canvas work a remote scan needs on this device. Behind an interface
 * because none of it can run in jsdom.
 */
export type FrameCodec = {
  /** Change the format of every frame encoded from here on. */
  setFormat: (format: RemoteFrameFormat) => void;
  /** Draw the square the model reads, exactly as the worker's preprocess would. */
  readInput: (request: DetectRequest) => ModelInput;
  /** The contact card's cutout of one box, from a whole frame. */
  cutCrop: (
    frame: ImageBitmap,
    box: NormalizedBox,
  ) => Promise<ImageBitmap | undefined>;
  /** A whole frame as a JPEG, for the detection saver. */
  encodeFrame: (frame: ImageBitmap) => Promise<Blob | undefined>;
};
