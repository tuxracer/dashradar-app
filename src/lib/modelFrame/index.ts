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
 * that shows it. The copy is the worker's own crop, scaled the same way, and
 * is handed on as the frame is posted, followed by whether it was answered or
 * skipped, so a view can tell the boxes of this scan from the last one's.
 * Nothing is drawn while nobody is subscribed.
 */
export const createModelFrameTap = ({
  createSurface = createCanvasSurface,
}: ModelFrameTapOptions = {}): ModelFrameTap => {
  const listeners = new Set<ModelFrameListener>();
  let surface: ModelFrameSurface | undefined;
  let waiting = false;

  const emit: ModelFrameListener = (event) => {
    for (const listener of [...listeners]) {
      listener(event);
    }
  };
  // Only a frame that was handed on is closed, so a late subscriber never
  // hears the end of a scan whose picture it was not shown.
  const close = (type: "answered" | "skipped") => {
    if (waiting) {
      waiting = false;
      emit({ type });
    }
  };

  return {
    posted: ({ frame, cropped, view, expectedMs }) => {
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
        : centerCropRegion(frame.width, frame.height, view.center, view.side);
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
      emit({ type: "posted", picture: surface.picture, view, expectedMs });
    },
    answered: () => {
      close("answered");
    },
    skipped: () => {
      close("skipped");
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          waiting = false;
        }
      };
    },
  };
};
