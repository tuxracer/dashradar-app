import { centerCropRegion } from "@/workers/detection/inference";
import { INPUT_SIZE } from "@/workers/detection/consts";
import type {
  ModelFrameListener,
  ModelFrameSurface,
  ModelFrameTap,
  ModelFrameTapOptions,
} from "./types";

export type * from "./types";

const createCanvasSurface = (): ModelFrameSurface | undefined => {
  const picture = document.createElement("canvas");
  picture.width = INPUT_SIZE;
  picture.height = INPUT_SIZE;
  const context = picture.getContext("2d");
  return context ? { picture, context } : undefined;
};

/**
 * Keeps a copy of the picture the model is reading, for the developer view
 * that shows it. The copy is the worker's own crop, scaled the same way, and it
 * is handed on only once that frame is answered, so the picture and the boxes
 * drawn over it always belong to one scan. A frame the scene gate skips is
 * replaced by the next one unseen. Nothing is drawn while nobody is subscribed.
 */
export const createModelFrameTap = ({
  createSurface = createCanvasSurface,
}: ModelFrameTapOptions = {}): ModelFrameTap => {
  const listeners = new Set<ModelFrameListener>();
  let surface: ModelFrameSurface | undefined;
  let waiting = false;

  return {
    posted: ({ frame, cropped, center, side }) => {
      if (listeners.size === 0) {
        return;
      }
      surface ??= createSurface();
      if (!surface) {
        return;
      }
      // A cropped frame is drawn whole, as the worker draws it: the resize
      // asked of the capture may have been declined.
      const region = cropped
        ? { sx: 0, sy: 0, side: frame.width }
        : centerCropRegion(frame.width, frame.height, center, side);
      surface.context.drawImage(
        frame,
        region.sx,
        region.sy,
        region.side,
        cropped ? frame.height : region.side,
        0,
        0,
        INPUT_SIZE,
        INPUT_SIZE,
      );
      waiting = true;
    },
    answered: () => {
      if (!waiting || !surface) {
        return;
      }
      waiting = false;
      for (const listener of [...listeners]) {
        listener(surface.picture);
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        // A copy taken for a listener that left must not reach the next one
        // as the answer to a later scan.
        if (listeners.size === 0) {
          waiting = false;
        }
      };
    },
  };
};
