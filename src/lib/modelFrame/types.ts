import type { FramePoint } from "@/workers/detection/inference";

/** The square a posted frame is read from, as the scan's own geometry. */
export type ModelFrameView = {
  /** Which kind of scan it is, as the planner names it. */
  kind: string;
  center?: FramePoint;
  side?: number;
};

/** A frame as it is handed to the worker, and how the model's square is cut. */
export type PostedFrame = {
  frame: ImageBitmap;
  /** Whether the bitmap is already the scanned square and nothing else. */
  cropped: boolean;
  view: ModelFrameView;
  /** How long the answer is expected to take, from the last one. */
  expectedMs: number;
};

/**
 * What happens to the picture the model is reading. `posted` carries the
 * picture, to be drawn before the call returns; the next event says whether
 * the model answered it or the still-scene check turned it away unread.
 */
export type ModelFrameEvent =
  | {
      type: "posted";
      picture: CanvasImageSource;
      view: ModelFrameView;
      expectedMs: number;
    }
  | { type: "answered" }
  | { type: "skipped" };

export type ModelFrameListener = (event: ModelFrameEvent) => void;

export type ModelFrameTap = {
  /** Called with each frame before it is transferred away. */
  posted: (posted: PostedFrame) => void;
  /** Called once the last posted frame's scan has been published. */
  answered: () => void;
  /** Called when the last posted frame was skipped as unchanged. */
  skipped: () => void;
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
