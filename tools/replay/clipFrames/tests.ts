// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { centeredView, sweepViews } from "@/lib/scanPlanner";
import { INPUT_SIZE } from "@/workers/detection/consts";
import { CENTERED_ARM, SWEEP_ARM } from "../simulateDrive";
import {
  createClipFrameSource,
  FFMPEG_BIN,
  isClipFrameError,
  probeClip,
  streamRegionInClip,
} from ".";
import type { ClipFrameErrorCode } from ".";

const UHD = { width: 3_840, height: 2_160 };
const FULL_HD = { width: 1_920, height: 1_080 };
const HD = { width: 1_280, height: 720 };
const SMALL = { width: 640, height: 360 };

const [LEFT, RIGHT] = sweepViews(SWEEP_ARM.stream);

const errorCode = (run: () => unknown): ClipFrameErrorCode | undefined => {
  try {
    run();
  } catch (error) {
    return isClipFrameError(error) ? error.code : undefined;
  }
  return undefined;
};

describe("streamRegionInClip", () => {
  it("reads the square stream as the clip's centered square", () => {
    expect(
      streamRegionInClip(UHD, CENTERED_ARM.stream, centeredView()),
    ).toEqual({ x: 840, y: 0, side: 2_160 });
  });

  it("scales a sweep view of the 1080p stream into the clip's own pixels", () => {
    expect(streamRegionInClip(UHD, SWEEP_ARM.stream, LEFT)).toEqual({
      x: 0,
      y: 0,
      side: 2_160,
    });
    expect(streamRegionInClip(UHD, SWEEP_ARM.stream, RIGHT)).toEqual({
      x: 1_680,
      y: 0,
      side: 2_160,
    });
  });

  it("keeps a view aimed past the edge inside the clip", () => {
    expect(
      streamRegionInClip(FULL_HD, SWEEP_ARM.stream, {
        kind: "sweep",
        center: { x: 1, y: 0 },
      }),
    ).toEqual({ x: 840, y: 0, side: 1_080 });
  });

  it("cuts a look from the clip's own pixels at the stream's scale", () => {
    const look = {
      kind: "look",
      center: { x: 0.5, y: 0.5 },
      side: 512,
    } as const;
    // A 4K clip standing in for a 1080p stream has two clip pixels per stream
    // pixel, so the look reads 1024 of them.
    expect(streamRegionInClip(UHD, SWEEP_ARM.stream, look)).toEqual({
      x: 1_408,
      y: 568,
      side: 1_024,
    });
    // A 720p clip has too few to be that look without upscaling.
    expect(
      errorCode(() => streamRegionInClip(HD, SWEEP_ARM.stream, look)),
    ).toBe("WOULD_UPSCALE");
  });

  it("refuses a view that covers fewer clip pixels than the model's input", () => {
    expect(
      errorCode(() => streamRegionInClip(SMALL, SWEEP_ARM.stream, LEFT)),
    ).toBe("WOULD_UPSCALE");
    expect(streamRegionInClip(HD, SWEEP_ARM.stream, LEFT).side).toBe(720);
  });

  it("refuses a clip that is not the shape of a wide stream", () => {
    expect(
      errorCode(() =>
        streamRegionInClip(
          { width: 1_440, height: 1_080 },
          SWEEP_ARM.stream,
          centeredView(),
        ),
      ),
    ).toBe("ASPECT_MISMATCH");
  });
});

const hasFfmpeg = (() => {
  try {
    execFileSync(FFMPEG_BIN, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasFfmpeg)("createClipFrameSource", () => {
  let dir: string;
  let clip: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "replay-clip-"));
    clip = join(dir, "halves.mp4");
    // Black on the left half, white on the right, so a crop's place is visible.
    execFileSync(FFMPEG_BIN, [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=black:s=1920x1080:r=10,drawbox=x=960:y=0:w=960:h=1080:color=white:t=fill",
      "-t",
      "2",
      "-pix_fmt",
      "yuv420p",
      clip,
    ]);
  }, 60_000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const red = (rgba512: Uint8ClampedArray, x: number): number =>
    rgba512[((INPUT_SIZE / 2) * INPUT_SIZE + x) * 4];

  it("measures the clip", async () => {
    const info = await probeClip(clip);
    expect(info).toMatchObject(FULL_HD);
    expect(info.durationSec).toBeCloseTo(2, 1);
  });

  it("returns the cropped region as one model input", async () => {
    const scan = createClipFrameSource(clip, FULL_HD, SWEEP_ARM.stream);
    // The clip turns white at its middle, which each square meets elsewhere.
    const centered = await scan(centeredView(), 1);
    expect(centered.rgba512).toHaveLength(INPUT_SIZE * INPUT_SIZE * 4);
    expect(red(centered.rgba512, 10)).toBeLessThan(40);
    expect(red(centered.rgba512, 500)).toBeGreaterThan(215);

    const left = await scan(LEFT, 1);
    expect(red(left.rgba512, 400)).toBeLessThan(40);

    const right = await scan(RIGHT, 1);
    expect(red(right.rgba512, 400)).toBeGreaterThan(215);
  });

  it("fails loudly past the last frame instead of returning a blank", async () => {
    const scan = createClipFrameSource(clip, FULL_HD, SWEEP_ARM.stream);
    await expect(scan(centeredView(), 30)).rejects.toMatchObject({
      code: "DECODE_FAILED",
    });
  });
});
