// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixedView } from "@/lib/scanPlanner";
import type { ScanView } from "@/lib/scanPlanner";
import { INPUT_SIZE } from "@/workers/detection/consts";
import { BASELINE_ARM, RANGE_ARM } from "../simulateDrive";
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

const tile = (
  x: number,
  y: number,
  kind: ScanView["kind"] = "far",
): ScanView => ({
  kind,
  zoom: FULL_HD.height / INPUT_SIZE,
  center: { x, y },
});

const errorCode = (run: () => unknown): ClipFrameErrorCode | undefined => {
  try {
    run();
  } catch (error) {
    return isClipFrameError(error) ? error.code : undefined;
  }
  return undefined;
};

describe("streamRegionInClip", () => {
  it("reads the baseline stream as the clip's centered square", () => {
    expect(streamRegionInClip(UHD, BASELINE_ARM.stream, fixedView(1))).toEqual({
      x: 840,
      y: 0,
      side: 2_160,
    });
  });

  it("scales a tile of the 1080p stream into the clip's own pixels", () => {
    expect(streamRegionInClip(UHD, RANGE_ARM.stream, tile(0.5, 0.5))).toEqual({
      x: 1_408,
      y: 568,
      side: 1_024,
    });
  });

  it("keeps a tile aimed past the edge inside the clip", () => {
    expect(
      streamRegionInClip(FULL_HD, RANGE_ARM.stream, tile(1, 0, "look")),
    ).toEqual({ x: 1_408, y: 0, side: 512 });
  });

  it("refuses a view that covers fewer clip pixels than the model's input", () => {
    expect(
      errorCode(() => streamRegionInClip(HD, RANGE_ARM.stream, tile(0.5, 0.5))),
    ).toBe("WOULD_UPSCALE");
    // The same clip still has enough pixels for the shrunk wide view.
    expect(streamRegionInClip(HD, RANGE_ARM.stream, fixedView(1)).side).toBe(
      720,
    );
  });

  it("refuses a clip that is not the shape of a wide stream", () => {
    expect(
      errorCode(() =>
        streamRegionInClip(
          { width: 1_440, height: 1_080 },
          RANGE_ARM.stream,
          fixedView(1),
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
    const scan = createClipFrameSource(clip, FULL_HD, RANGE_ARM.stream);
    const centered = await scan(tile(0.5, 0.5), 1);
    expect(centered.rgba512).toHaveLength(INPUT_SIZE * INPUT_SIZE * 4);
    expect(red(centered.rgba512, 10)).toBeLessThan(40);
    expect(red(centered.rgba512, 500)).toBeGreaterThan(215);

    const right = await scan(tile(0.9, 0.5, "look"), 1);
    expect(red(right.rgba512, 10)).toBeGreaterThan(215);

    const wide = await scan(fixedView(1), 1);
    expect(red(wide.rgba512, 10)).toBeLessThan(40);
    expect(red(wide.rgba512, 500)).toBeGreaterThan(215);
  });

  it("fails loudly past the last frame instead of returning a blank", async () => {
    const scan = createClipFrameSource(clip, FULL_HD, RANGE_ARM.stream);
    await expect(scan(fixedView(1), 30)).rejects.toMatchObject({
      code: "DECODE_FAILED",
    });
  });
});
