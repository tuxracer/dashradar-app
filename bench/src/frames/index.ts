import { INPUT_SIZE } from "@/workers/detection/consts";
import { centerCropRegion } from "@/workers/detection/inference";
import {
  MAX_FRAMES,
  TEST_CARD_SEED,
  TEST_CARD_SIZE,
  VIDEO_FIRST_FRAME_SEC,
  VIDEO_SEEK_TIMEOUT_MS,
} from "./consts";

export * from "./consts";

export type FrameKind = "synthetic" | "image" | "video";

/**
 * One model input held by the page. Deliberately nothing but pixels and where
 * they came from in the broadest terms: no file name, no metadata, so nothing
 * about a person's photos can reach the results.
 */
export type Frame = { kind: FrameKind; bitmap: ImageBitmap };

/**
 * The centered square scaled to the model input, the same call with the same
 * options as the app's `captureModelInput`, so a frame here reaches the worker
 * exactly as a camera frame does.
 */
const toModelInput = (
  source: ImageBitmapSource,
  width: number,
  height: number,
): Promise<ImageBitmap> => {
  const { sx, sy, side } = centerCropRegion(width, height);
  return createImageBitmap(source, sx, sy, side, side, {
    resizeWidth: INPUT_SIZE,
    resizeHeight: INPUT_SIZE,
    resizeQuality: "medium",
  });
};

/** Small seeded generator (mulberry32), so the card's grain is repeatable. */
const seededRandom = (seed: number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

/**
 * A drawn road scene: sky, a road running to a vanishing point, lane marks and
 * a few vehicle-shaped boxes, with fixed grain over it. Not a photo and not
 * expected to trigger a detection; it gives every device the same pixels to
 * time, and gives the output comparison real activations to compare.
 */
export const syntheticFrame = async (): Promise<Frame> => {
  const size = TEST_CARD_SIZE;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("This browser cannot draw the test card");
  }
  const horizon = size * 0.45;
  const sky = context.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, "#5d8fd1");
  sky.addColorStop(1, "#cfdcec");
  context.fillStyle = sky;
  context.fillRect(0, 0, size, horizon);
  context.fillStyle = "#8a7f6a";
  context.fillRect(0, horizon, size, size - horizon);
  // The road, narrowing to the horizon.
  context.fillStyle = "#3b3d42";
  context.beginPath();
  context.moveTo(size * 0.47, horizon);
  context.lineTo(size * 0.53, horizon);
  context.lineTo(size * 0.98, size);
  context.lineTo(size * 0.02, size);
  context.closePath();
  context.fill();
  // Lane dashes, growing toward the camera.
  context.fillStyle = "#e8e4d0";
  for (let step = 0; step < 9; step += 1) {
    const near = (step + 0.6) / 9;
    const y = horizon + (size - horizon) * near * near;
    const length = 6 + 70 * near * near;
    const width = 2 + 14 * near;
    context.fillRect(size / 2 - width / 2, y, width, length);
  }
  // Vehicle-shaped boxes at three distances: body, windows, wheels.
  const vehicle = (cx: number, bottom: number, w: number, body: string) => {
    const h = w * 0.75;
    context.fillStyle = body;
    context.fillRect(cx - w / 2, bottom - h, w, h * 0.85);
    context.fillStyle = "#1c2733";
    context.fillRect(cx - w * 0.38, bottom - h * 0.92, w * 0.76, h * 0.3);
    context.fillStyle = "#101010";
    context.fillRect(cx - w * 0.45, bottom - h * 0.2, w * 0.2, h * 0.2);
    context.fillRect(cx + w * 0.25, bottom - h * 0.2, w * 0.2, h * 0.2);
  };
  vehicle(size * 0.5, size * 0.5, size * 0.035, "#d9d9d9");
  vehicle(size * 0.42, size * 0.6, size * 0.09, "#7a1f1f");
  vehicle(size * 0.68, size * 0.8, size * 0.2, "#f2f2f2");
  // Fixed grain, so the input is not flat fills a model sees nothing in.
  const random = seededRandom(TEST_CARD_SEED);
  const image = context.getImageData(0, 0, size, size);
  for (let i = 0; i < image.data.length; i += 4) {
    const grain = (random() - 0.5) * 24;
    image.data[i] += grain;
    image.data[i + 1] += grain;
    image.data[i + 2] += grain;
  }
  context.putImageData(image, 0, 0);
  const bitmap = await toModelInput(canvas, size, size);
  canvas.width = 0;
  canvas.height = 0;
  return { kind: "synthetic", bitmap };
};

const once = (
  target: EventTarget,
  event: string,
  timeoutMs: number,
): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for the video to report ${event}`));
    }, timeoutMs);
    const onEvent = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("The video could not be read"));
    };
    const cleanup = () => {
      clearTimeout(timer);
      target.removeEventListener(event, onEvent);
      target.removeEventListener("error", onError);
    };
    target.addEventListener(event, onEvent);
    target.addEventListener("error", onError);
  });

/** Frames from one video, one every `everySec` seconds, up to `room` of them. */
const videoFrames = async (
  file: File,
  everySec: number,
  room: number,
  onProgress: (text: string) => void,
): Promise<{ frames: Frame[]; tooSmall: number }> => {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const frames: Frame[] = [];
  try {
    video.src = url;
    await once(video, "loadeddata", VIDEO_SEEK_TIMEOUT_MS);
    // The app never upscales what the model reads, so neither does this page.
    if (Math.min(video.videoWidth, video.videoHeight) < INPUT_SIZE) {
      return { frames, tooSmall: 1 };
    }
    const step = Math.max(everySec, 0.1);
    for (
      let at = Math.min(VIDEO_FIRST_FRAME_SEC, video.duration / 2);
      at < video.duration && frames.length < room;
      at += step
    ) {
      video.currentTime = at;
      await once(video, "seeked", VIDEO_SEEK_TIMEOUT_MS);
      frames.push({
        kind: "video",
        bitmap: await toModelInput(video, video.videoWidth, video.videoHeight),
      });
      onProgress(`Reading a video: ${frames.length} frames so far`);
    }
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
  return { frames, tooSmall: 0 };
};

export type LoadedFrames = {
  frames: Frame[];
  /** Files skipped for being smaller than the model input on one side. */
  tooSmall: number;
  /** Files that could not be decoded. */
  unreadable: number;
  /** True when the page's frame limit cut the load short. */
  limited: boolean;
};

/**
 * Turn files picked on this device into model inputs. Everything happens in
 * the page: the files are decoded, cropped and scaled here and nothing about
 * them is kept except the pixels the model will read.
 */
export const framesFromFiles = async (
  files: readonly File[],
  {
    videoEverySec,
    room = MAX_FRAMES,
    onProgress,
  }: {
    videoEverySec: number;
    room?: number;
    onProgress: (text: string) => void;
  },
): Promise<LoadedFrames> => {
  const result: LoadedFrames = {
    frames: [],
    tooSmall: 0,
    unreadable: 0,
    limited: false,
  };
  for (const file of files) {
    const left = room - result.frames.length;
    if (left <= 0) {
      result.limited = true;
      break;
    }
    try {
      if (file.type.startsWith("video/")) {
        const { frames, tooSmall } = await videoFrames(
          file,
          videoEverySec,
          left,
          onProgress,
        );
        result.frames.push(...frames);
        result.tooSmall += tooSmall;
        continue;
      }
      const source = await createImageBitmap(file);
      try {
        if (Math.min(source.width, source.height) < INPUT_SIZE) {
          result.tooSmall += 1;
          continue;
        }
        result.frames.push({
          kind: "image",
          bitmap: await toModelInput(source, source.width, source.height),
        });
      } finally {
        source.close();
      }
      onProgress(`Reading photos: ${result.frames.length} frames so far`);
    } catch {
      result.unreadable += 1;
    }
  }
  return result;
};
