// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseReplayArgs } from ".";

const BASE = ["--labels", "labels.json", "--clips-dir", "clips"];

const usageError = (argv: string[]): string | undefined => {
  try {
    parseReplayArgs(argv);
  } catch (error) {
    return error instanceof Error ? error.name : undefined;
  }
  return undefined;
};

describe("parseReplayArgs", () => {
  it("scores both arms unless one is named", () => {
    const both = parseReplayArgs([...BASE, "--weights", "m.onnx"]);
    expect(both.arms).toEqual(["baseline", "range"]);
    const one = parseReplayArgs([
      ...BASE,
      "--weights",
      "m.onnx",
      "--arm",
      "range",
    ]);
    expect(one.arms).toEqual(["range"]);
  });

  it("requires weights unless a fake model stands in", () => {
    expect(usageError(BASE)).toBe("ReplayUsageError");
    expect(parseReplayArgs([...BASE, "--fake-model", "empty"]).weights).toBe(
      undefined,
    );
  });

  it("rejects an arm, a number, or a fake model it does not know", () => {
    const withWeights = [...BASE, "--weights", "m.onnx"];
    expect(usageError([...withWeights, "--arm", "zoom"])).toBe(
      "ReplayUsageError",
    );
    expect(usageError([...withWeights, "--round-trip-ms", "fast"])).toBe(
      "ReplayUsageError",
    );
    expect(usageError([...withWeights, "--fake-model", "oracle"])).toBe(
      "ReplayUsageError",
    );
  });
});
