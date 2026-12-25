// @vitest-environment node
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { INPUT_SIZE } from "@/workers/detection/consts";
import { loadOnnxModel } from ".";

/**
 * A 430-byte graph with the app's signature: two queries, a head three wide,
 * and a `names` map of police and car. Query 0's police logit rises with the
 * input's mean, so a white frame detects and a black one does not.
 */
const TINY_MODEL = fileURLToPath(
  new URL("./fixtures/tiny.onnx", import.meta.url),
);

const solid = (value: number) =>
  new Uint8ClampedArray(INPUT_SIZE * INPUT_SIZE * 4).fill(value);

describe("loadOnnxModel", () => {
  it("runs a checkpoint on the CPU and decodes it with the file's own labels", async () => {
    const infer = await loadOnnxModel(TINY_MODEL);
    const [detection, ...rest] = await infer(solid(255), 0.3);
    expect(rest).toEqual([]);
    expect(detection.label).toBe("police");
    expect(detection.score).toBeGreaterThan(0.8);
    expect(detection.box.xmin).toBeCloseTo(0.4);
    expect(detection.box.ymax).toBeCloseTo(0.55);
    expect(await infer(solid(0), 0.3)).toEqual([]);
  });

  it("decodes at the floor it is handed", async () => {
    const infer = await loadOnnxModel(TINY_MODEL);
    expect(await infer(solid(255), 0.95)).toEqual([]);
  });

  it("names the file when it cannot be loaded", async () => {
    const notAModel = fileURLToPath(import.meta.url);
    await expect(loadOnnxModel(notAModel)).rejects.toMatchObject({
      code: "SESSION_FAILED",
    });
  });
});
