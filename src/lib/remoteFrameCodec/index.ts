import { sceneSignature } from "@/lib/sceneChange";
import {
  INPUT_SIZE,
  SAVED_FRAME_JPEG_QUALITY,
} from "@/workers/detection/consts";
import { centerCropRegion, cropRect } from "@/workers/detection/inference";
import {
  READ_PROBE_SIZE,
  REMOTE_FRAME_FORMAT_DEFAULT,
  REMOTE_JPEG_QUALITY,
  REMOTE_LOSSLESS_QUALITY,
  REMOTE_WEBP_QUALITY,
} from "./consts";
import type { FrameCodec, RemoteFrameFormat } from "./types";

export * from "./consts";
export * from "./types";

/** The encoder settings behind each format. */
const ENCODINGS: Record<RemoteFrameFormat, { type: string; quality: number }> =
  {
    jpeg: { type: "image/jpeg", quality: REMOTE_JPEG_QUALITY },
    webp: { type: "image/webp", quality: REMOTE_WEBP_QUALITY },
    lossless: { type: "image/webp", quality: REMOTE_LOSSLESS_QUALITY },
  };

/**
 * The frame handling a remote scan does on this device in place of the worker:
 * cutting the model's input, the contact cutout, and the saved frame. Each
 * mirrors the worker's own version, so a change to how the worker cuts or
 * scales has to be made here too.
 */
export const createFrameCodec = (): FrameCodec => {
  // Reused across frames, which is safe because one frame is in flight.
  const canvas = new OffscreenCanvas(INPUT_SIZE, INPUT_SIZE);
  const context = canvas.getContext("2d", { willReadFrequently: true });

  // Temporary: measures what the read's time is spent on. Remove with
  // `ReadParts` once a phone has answered that.
  const probe = new OffscreenCanvas(READ_PROBE_SIZE, READ_PROBE_SIZE);
  const probeContext = probe.getContext("2d", { willReadFrequently: true });

  let format: RemoteFrameFormat = REMOTE_FRAME_FORMAT_DEFAULT;

  return {
    setFormat: (next) => {
      format = next;
    },
    readInput: ({ frame, center, side, source }) => {
      if (!context) {
        throw new Error("No 2d context for the model input");
      }
      // A pre-cropped frame is already the view's square; a whole one is cut
      // here. The same two branches as the worker's preprocess.
      const region = source
        ? { sx: 0, sy: 0, sw: frame.width, sh: frame.height }
        : (({ sx, sy, side: edge }) => ({ sx, sy, sw: edge, sh: edge }))(
            centerCropRegion(frame.width, frame.height, center, side),
          );
      const probeStart = performance.now();
      probeContext?.drawImage(
        frame,
        region.sx,
        region.sy,
        region.sw,
        region.sh,
        0,
        0,
        READ_PROBE_SIZE,
        READ_PROBE_SIZE,
      );
      probeContext?.getImageData(0, 0, READ_PROBE_SIZE, READ_PROBE_SIZE);
      const drawStart = performance.now();
      context.drawImage(
        frame,
        region.sx,
        region.sy,
        region.sw,
        region.sh,
        0,
        0,
        INPUT_SIZE,
        INPUT_SIZE,
      );
      const pixelsStart = performance.now();
      const pixels = context.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE);
      const checkStart = performance.now();
      const signature = sceneSignature(pixels);
      const encoding = format;
      return {
        signature,
        parts: {
          probeMs: drawStart - probeStart,
          drawMs: pixelsStart - drawStart,
          pixelsMs: checkStart - pixelsStart,
          checkMs: performance.now() - checkStart,
        },
        format: encoding,
        encode: () => canvas.convertToBlob(ENCODINGS[encoding]),
      };
    },
    cutCrop: async (frame, box) => {
      const rect = cropRect(box, frame.width, frame.height);
      if (!rect) {
        return undefined;
      }
      try {
        return await createImageBitmap(
          frame,
          rect.sx,
          rect.sy,
          rect.sw,
          rect.sh,
          { resizeWidth: rect.resizeWidth, resizeHeight: rect.resizeHeight },
        );
      } catch {
        // A degenerate rect or a platform limit; the result goes without it.
        return undefined;
      }
    },
    encodeFrame: async (frame) => {
      const whole = new OffscreenCanvas(frame.width, frame.height);
      try {
        whole.getContext("2d")?.drawImage(frame, 0, 0);
        return await whole.convertToBlob({
          type: "image/jpeg",
          quality: SAVED_FRAME_JPEG_QUALITY,
        });
      } catch {
        return undefined;
      } finally {
        // WebKit reclaims a dropped canvas lazily; zeroing it frees it now.
        whole.width = 0;
        whole.height = 0;
      }
    },
  };
};
