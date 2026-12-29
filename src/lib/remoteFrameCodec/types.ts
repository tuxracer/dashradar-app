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
 * Temporary: three other ways of getting a frame's pixels, timed beside the
 * read in use to find one that skips its stall. Nothing reads what they return.
 */
export type ReadProbe = {
  /** The camera's video drawn straight into a canvas and read back. */
  cameraDrawMs?: number;
  /** The camera's own frame copied out in whatever format it arrives in. */
  cameraCopyMs?: number;
  cameraFormat?: string;
  /** The captured bitmap copied out as a video frame. */
  bitmapCopyMs?: number;
};

export const isReadProbe = (value: unknown): value is ReadProbe =>
  isPlainObject(value) &&
  [value.cameraDrawMs, value.cameraCopyMs, value.bitmapCopyMs].every(
    (ms) => ms === undefined || isNumber(ms),
  ) &&
  (value.cameraFormat === undefined || isString(value.cameraFormat));

/** One frame's model input, read once and encoded only if it is worth sending. */
export type ModelInput = {
  /** What the scene-change gate compares, taken from the pixels to be sent. */
  signature: SceneSignature;
  /** The format `encode` will use, fixed when the input was read. */
  format: RemoteFrameFormat;
  encode: () => Promise<Blob>;
};

/**
 * The canvas work a remote scan needs on this device. Behind an interface
 * because none of it can run in jsdom.
 */
export type FrameCodec = {
  /** Change the format of every frame encoded from here on. */
  setFormat: (format: RemoteFrameFormat) => void;
  /** Temporary: time the other ways of reading a frame; see `ReadProbe`. */
  probeReads?: (frame: ImageBitmap) => Promise<ReadProbe>;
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
