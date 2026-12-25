import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isArray, isNumber, isPlainObject, isString } from "remeda";
import type { Size } from "@/lib/detection";
import type { ScanView } from "@/lib/scanPlanner";
import { INPUT_SIZE } from "@/workers/detection/consts";
import { centerCropRegion } from "@/workers/detection/inference";
import type { ScanFrame } from "../simulateDrive";
import {
  ASPECT_TOLERANCE,
  BYTES_PER_PIXEL,
  FFMPEG_BIN,
  FFPROBE_BIN,
  HALF_TURN_DEG,
  NATIVE_PIXEL_SLACK,
  RIGHT_ANGLE_DEG,
} from "./consts";
import { ClipFrameError } from "./types";
import type { ClipInfo, ClipRegion } from "./types";

export * from "./consts";
export * from "./types";

const run = promisify(execFile);

/** Whether a rotation tag turns the picture onto its side. */
const isQuarterTurn = (rotationDeg: number): boolean =>
  Math.abs(rotationDeg) % HALF_TURN_DEG === RIGHT_ANGLE_DEG;

const FRAME_BYTES = INPUT_SIZE * INPUT_SIZE * BYTES_PER_PIXEL;

/**
 * Where the emulated stream sits in the clip: the offset of its top-left corner
 * and how many clip pixels one stream pixel covers. A square stream is the
 * clip's centered square, as a phone crops its sensor to grant one; any other
 * stream is the whole clip, which then has to be the same shape.
 */
const streamPlacement = (
  clip: Size,
  stream: Size,
): { x: number; y: number; scale: number } => {
  if (stream.width === stream.height) {
    const side = Math.min(clip.width, clip.height);
    return {
      x: (clip.width - side) / 2,
      y: (clip.height - side) / 2,
      scale: side / stream.width,
    };
  }
  const clipAspect = clip.width / clip.height;
  const streamAspect = stream.width / stream.height;
  if (Math.abs(clipAspect / streamAspect - 1) > ASPECT_TOLERANCE) {
    throw new ClipFrameError(
      "ASPECT_MISMATCH",
      `A ${clip.width}x${clip.height} clip cannot stand in for a ${stream.width}x${stream.height} stream: the shapes differ. Record 16:9 landscape.`,
    );
  }
  return { x: 0, y: 0, scale: clip.width / stream.width };
};

/**
 * The square of clip pixels a view of the stream reads. Refuses a view that
 * would cover fewer clip pixels than the model's input: the app never upscales
 * a frame, so a clip that small cannot say what the app would have seen.
 */
export const streamRegionInClip = (
  clip: Size,
  stream: Size,
  view: ScanView,
): ClipRegion => {
  const { x, y, scale } = streamPlacement(clip, stream);
  const { sx, sy, side } = centerCropRegion(
    stream.width,
    stream.height,
    view.zoom,
    view.center,
  );
  const clipSide = side * scale;
  if (clipSide < INPUT_SIZE - NATIVE_PIXEL_SLACK) {
    throw new ClipFrameError(
      "WOULD_UPSCALE",
      `The ${view.kind} view covers ${Math.round(clipSide)} px of a ${clip.width}x${clip.height} clip, under the model's ${INPUT_SIZE}. Scoring it would mean upscaling; use the phone's full-resolution recording.`,
    );
  }
  const roundedSide = Math.round(clipSide);
  return {
    // Rounding the side up by a fraction must not push the square off the clip.
    x: Math.min(Math.round(x + sx * scale), clip.width - roundedSide),
    y: Math.min(Math.round(y + sy * scale), clip.height - roundedSide),
    side: roundedSide,
  };
};

/**
 * One ffmpeg run that seeks, crops, and writes a single raw RGBA frame to
 * stdout. `-ss` before `-i` seeks by keyframe and then decodes to the exact
 * time, so a scan costs a few frames of decoding rather than the whole clip.
 */
export const frameArgs = (
  file: string,
  region: ClipRegion,
  atSec: number,
): string[] => {
  const crop = `crop=${region.side}:${region.side}:${region.x}:${region.y}:exact=1`;
  // Area averaging is the honest way down; a region already at size is left alone.
  const filters =
    region.side === INPUT_SIZE
      ? crop
      : `${crop},scale=${INPUT_SIZE}:${INPUT_SIZE}:flags=area`;
  return [
    "-v",
    "error",
    "-ss",
    atSec.toFixed(3),
    "-i",
    file,
    "-frames:v",
    "1",
    "-an",
    "-sn",
    "-vf",
    filters,
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgba",
    "pipe:1",
  ];
};

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Read a clip's displayed size and length with ffprobe. */
export const probeClip = async (file: string): Promise<ClipInfo> => {
  let parsed: unknown;
  try {
    const { stdout } = await run(FFPROBE_BIN, [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height:stream_side_data=rotation:format=duration",
      "-of",
      "json",
      file,
    ]);
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw new ClipFrameError(
      "PROBE_FAILED",
      `ffprobe could not read ${file}: ${describe(error)}`,
    );
  }
  const stream =
    isPlainObject(parsed) && isArray(parsed.streams)
      ? parsed.streams[0]
      : undefined;
  const format = isPlainObject(parsed) ? parsed.format : undefined;
  const durationSec =
    isPlainObject(format) && isString(format.duration)
      ? Number.parseFloat(format.duration)
      : Number.NaN;
  if (
    !isPlainObject(stream) ||
    !isNumber(stream.width) ||
    !isNumber(stream.height) ||
    !Number.isFinite(durationSec)
  ) {
    throw new ClipFrameError(
      "PROBE_FAILED",
      `${file} has no video stream ffprobe could measure.`,
    );
  }
  const sideData = isArray(stream.side_data_list) ? stream.side_data_list : [];
  const rotation = sideData
    .map((entry) => (isPlainObject(entry) ? entry.rotation : undefined))
    .find(isNumber);
  // ffmpeg applies the rotation tag when decoding, so regions are in turned pixels.
  const turned = rotation !== undefined && isQuarterTurn(rotation);
  return {
    width: turned ? stream.height : stream.width,
    height: turned ? stream.width : stream.height,
    durationSec,
  };
};

/** A frame getter that spawns ffmpeg once per scan against one clip. */
export const createClipFrameSource =
  (file: string, clip: Size, stream: Size): ScanFrame =>
  async (view, atSec) => {
    const region = streamRegionInClip(clip, stream, view);
    let stdout: Buffer;
    try {
      ({ stdout } = await run(FFMPEG_BIN, frameArgs(file, region, atSec), {
        encoding: "buffer",
        maxBuffer: FRAME_BYTES,
      }));
    } catch (error) {
      throw new ClipFrameError(
        "DECODE_FAILED",
        `ffmpeg could not read ${file} at ${atSec.toFixed(3)} s: ${describe(error)}`,
      );
    }
    if (stdout.byteLength !== FRAME_BYTES) {
      throw new ClipFrameError(
        "DECODE_FAILED",
        `ffmpeg returned ${stdout.byteLength} bytes for ${file} at ${atSec.toFixed(3)} s, expected ${FRAME_BYTES}. The time may be past the last frame.`,
      );
    }
    const rgba512 = new Uint8ClampedArray(FRAME_BYTES);
    rgba512.set(stdout);
    return { rgba512 };
  };
