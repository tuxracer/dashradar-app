import type { FramePoint } from "@/workers/detection/inference";

/** A frame as it is handed to the worker, and how the model's square is cut. */
export type PostedFrame = {
  frame: ImageBitmap;
  /** Whether the bitmap is already the scanned square and nothing else. */
  cropped: boolean;
  center?: FramePoint;
  side?: number;
};

/** Receives the answered picture, to be drawn before the call returns. */
export type ModelFrameListener = (picture: CanvasImageSource) => void;

export type ModelFrameTap = {
  /** Called with each frame before it is transferred away. */
  posted: (posted: PostedFrame) => void;
  /** Called when the model has answered the last posted frame. */
  answered: () => void;
  subscribe: (listener: ModelFrameListener) => () => void;
};

export type ModelFrameTapOptions = {
  /** Where the copy is kept; a canvas the size of the model's input by default. */
  createSurface?: () => ModelFrameSurface | undefined;
};

export type ModelFrameSurface = {
  picture: CanvasImageSource;
  context: Pick<CanvasRenderingContext2D, "drawImage">;
};
