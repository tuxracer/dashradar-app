export type ClipInfo = {
  /** Displayed size, after any rotation tag is applied. */
  width: number;
  height: number;
  durationSec: number;
};

/** A square of the clip's own pixels. */
export type ClipRegion = { x: number; y: number; side: number };

export type ClipFrameErrorCode =
  /** The clip is not the shape of the stream it stands in for. */
  | "ASPECT_MISMATCH"
  /** The view covers fewer clip pixels than the model's input has. */
  | "WOULD_UPSCALE"
  | "PROBE_FAILED"
  | "DECODE_FAILED";

export class ClipFrameError extends Error {
  readonly code: ClipFrameErrorCode;

  constructor(code: ClipFrameErrorCode, message: string) {
    super(message);
    this.name = "ClipFrameError";
    this.code = code;
  }
}

export const isClipFrameError = (error: unknown): error is ClipFrameError =>
  error instanceof ClipFrameError;
