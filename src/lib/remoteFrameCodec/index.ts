import { sceneSignature } from "@/lib/sceneChange";
import {
  INPUT_SIZE,
  SAVED_FRAME_JPEG_QUALITY,
} from "@/workers/detection/consts";
import { loadYuvAccelerator, rgbaFromYuv } from "@/lib/yuvSquare";
import type { YuvAccelerator, YuvFormat, YuvMatrix } from "@/lib/yuvSquare";
import { centerCropRegion, cropRect } from "@/workers/detection/inference";
import {
  HD_MIN_HEIGHT,
  REMOTE_FRAME_FORMAT_DEFAULT,
  REMOTE_JPEG_QUALITY,
  REMOTE_LOSSLESS_QUALITY,
  REMOTE_WEBP_QUALITY,
} from "./consts";
import type { DetectRequest, FrameCodec, RemoteFrameFormat } from "./types";

export * from "./consts";
export * from "./types";

/** The encoder settings behind each format. */
const ENCODINGS: Record<RemoteFrameFormat, { type: string; quality: number }> =
  {
    jpeg: { type: "image/jpeg", quality: REMOTE_JPEG_QUALITY },
    webp: { type: "image/webp", quality: REMOTE_WEBP_QUALITY },
    lossless: { type: "image/webp", quality: REMOTE_LOSSLESS_QUALITY },
  };

const isYuvFormat = (format: string | null): format is YuvFormat =>
  format === "I420" || format === "NV12";

/**
 * The matrix a frame's colors were encoded with. One that does not say is
 * read the way a browser reads it: high-definition sizes as BT.709.
 */
const matrixOf = (camera: VideoFrame): YuvMatrix => {
  const { matrix } = camera.colorSpace;
  if (matrix === "bt709") {
    return "bt709";
  }
  if (matrix === "bt470bg" || matrix === "smpte170m") {
    return "bt601";
  }
  return camera.codedHeight >= HD_MIN_HEIGHT ? "bt709" : "bt601";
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

  let format: RemoteFrameFormat = REMOTE_FRAME_FORMAT_DEFAULT;
  let video: HTMLVideoElement | undefined;
  // Grown to the largest square copied, so a scan does not allocate megabytes.
  let planes = new Uint8Array(0);
  // Sums the square sixteen samples at a time where the browser can; until it
  // loads, and where it cannot, the plain loop does the same work.
  let accelerator: YuvAccelerator | undefined;
  loadYuvAccelerator(INPUT_SIZE).then(
    (loaded) => {
      accelerator = loaded;
    },
    () => undefined,
  );

  /**
   * The view's square read straight from the camera's own frame, with no
   * canvas: on some phones every canvas read of a captured frame stalls for
   * tens of milliseconds, while the camera's frame is ordinary memory. It is
   * the frame playing now, a moment later than the one the engine captured.
   * Undefined whenever the frame is not one this can read exactly, which
   * leaves the canvas to do it.
   */
  const readCamera = async ({
    frame,
    center,
    side,
    source,
  }: DetectRequest): Promise<
    | { pixels: ImageData; readFrom: string; copyMs: number; convertMs: number }
    | undefined
  > => {
    if (!video || typeof VideoFrame === "undefined") {
      return undefined;
    }
    const size = source ?? { width: frame.width, height: frame.height };
    const camera = new VideoFrame(video);
    try {
      const visible = camera.visibleRect;
      // A frame stored turned or mirrored would be read as it is stored. The
      // two fields are newer than the DOM typings.
      const {
        rotation,
        flip,
      }: VideoFrame & {
        rotation?: number;
        flip?: boolean;
      } = camera;
      if (
        !isYuvFormat(camera.format) ||
        !visible ||
        rotation ||
        flip ||
        visible.width !== size.width ||
        visible.height !== size.height
      ) {
        return undefined;
      }
      const region = centerCropRegion(size.width, size.height, center, side);
      // Even pixels, as a format with half-size chroma requires.
      const edge = Math.floor(region.side) & ~1;
      const rect = {
        x: visible.x + (Math.floor(region.sx) & ~1),
        y: visible.y + (Math.floor(region.sy) & ~1),
        width: edge,
        height: edge,
      };
      // Never enlarged: a square smaller than the input is the canvas's.
      if (edge < INPUT_SIZE) {
        return undefined;
      }
      const bytes = camera.allocationSize({ rect });
      // One read: the accelerator may finish loading during the copy.
      const fast = accelerator;
      if (!fast && planes.byteLength < bytes) {
        planes = new Uint8Array(bytes);
      }
      // Copied straight into the accelerator's own memory when there is one.
      const data = fast ? fast.planes(bytes) : planes;
      const copyStart = performance.now();
      const layout = await camera.copyTo(data, { rect });
      const convertStart = performance.now();
      const fullRange = camera.colorSpace.fullRange ?? false;
      const matrix = matrixOf(camera);
      const rgba = rgbaFromYuv(
        {
          data,
          layout,
          format: camera.format,
          side: edge,
          matrix,
          fullRange,
        },
        INPUT_SIZE,
        fast,
      );
      return {
        copyMs: convertStart - copyStart,
        convertMs: performance.now() - convertStart,
        pixels: new ImageData(rgba, INPUT_SIZE, INPUT_SIZE),
        readFrom: `camera ${camera.format} ${matrix} ${fullRange ? "full" : "limited"}${fast ? ", wasm" : ""}`,
      };
    } finally {
      camera.close();
    }
  };

  return {
    setFormat: (next) => {
      format = next;
    },
    setVideo: (next) => {
      video = next;
    },
    readInput: async (request) => {
      if (!context) {
        throw new Error("No 2d context for the model input");
      }
      const encoding = format;
      const encode = () => canvas.convertToBlob(ENCODINGS[encoding]);
      // Any failure to read the camera's frame is the canvas's to cover.
      const camera = await readCamera(request).catch(() => undefined);
      if (camera) {
        context.putImageData(camera.pixels, 0, 0);
        return {
          signature: sceneSignature(camera.pixels),
          format: encoding,
          readFrom: camera.readFrom,
          copyMs: camera.copyMs,
          convertMs: camera.convertMs,
          encode,
        };
      }
      const { frame, center, side, source } = request;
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
      return { signature, format: encoding, readFrom: "canvas", encode };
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
