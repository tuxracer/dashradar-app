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
  it("scores the default arms unless one is named", () => {
    const both = parseReplayArgs([...BASE, "--weights", "m.onnx"]);
    expect(both.arms).toEqual(["centered", "sweep", "look"]);
    const one = parseReplayArgs([
      ...BASE,
      "--weights",
      "m.onnx",
      "--arm",
      "sweep",
    ]);
    expect(one.arms).toEqual(["sweep"]);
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
