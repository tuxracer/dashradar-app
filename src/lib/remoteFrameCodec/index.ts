import { sceneSignature } from "@/lib/sceneChange";
import {
  INPUT_SIZE,
  SAVED_FRAME_JPEG_QUALITY,
} from "@/workers/detection/consts";
import { centerCropRegion, cropRect } from "@/workers/detection/inference";
import {
  REMOTE_FRAME_FORMAT_DEFAULT,
  REMOTE_JPEG_QUALITY,
  REMOTE_LOSSLESS_QUALITY,
  REMOTE_WEBP_QUALITY,
} from "./consts";
import type { FrameCodec, ReadProbe, RemoteFrameFormat } from "./types";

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

  // Temporary, with `probeReads`: a second canvas so the probe cannot disturb
  // the one a frame is being encoded from.
  const probeCanvas = new OffscreenCanvas(INPUT_SIZE, INPUT_SIZE);
  const probeContext = probeCanvas.getContext("2d", {
    willReadFrequently: true,
  });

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
      const signature = sceneSignature(
        context.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE),
      );
      const encoding = format;
      return {
        signature,
        format: encoding,
        encode: () => canvas.convertToBlob(ENCODINGS[encoding]),
      };
    },
    probeReads: async (frame) => {
      const result: ReadProbe = {};
      /** Run one way of reading, and leave its time out if the browser cannot. */
      const timed = async (read: () => Promise<void> | void) => {
        const start = performance.now();
        try {
          await read();
          return performance.now() - start;
        } catch {
          return undefined;
        }
      };
      const video = document.querySelector("video");
      if (video && video.videoWidth > 0) {
        // The full short edge, on even pixels as a subsampled copy requires.
        const side = Math.min(video.videoWidth, video.videoHeight) & ~1;
        const sx = ((video.videoWidth - side) / 2) & ~1;
        const sy = ((video.videoHeight - side) / 2) & ~1;
        result.cameraDrawMs = await timed(() => {
          probeContext?.drawImage(
            video,
            sx,
            sy,
            side,
            side,
            0,
            0,
            INPUT_SIZE,
            INPUT_SIZE,
          );
          probeContext?.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE);
        });
        result.cameraCopyMs = await timed(async () => {
          const camera = new VideoFrame(video);
          try {
            result.cameraFormat = camera.format ?? "unknown";
            const rect = { x: sx, y: sy, width: side, height: side };
            await camera.copyTo(
              new Uint8Array(camera.allocationSize({ rect })),
              { rect },
            );
          } finally {
            camera.close();
          }
        });
      }
      result.bitmapCopyMs = await timed(async () => {
        const copy = new VideoFrame(frame, { timestamp: 0 });
        try {
          await copy.copyTo(new Uint8Array(copy.allocationSize()));
        } finally {
          copy.close();
        }
      });
      return result;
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
