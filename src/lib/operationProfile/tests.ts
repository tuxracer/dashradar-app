import { describe, expect, it } from "vitest";
import { parseOperationProfile } from "./index";

/** A profile line as onnxruntime prints it: one event, trailing comma. */
const line = (event: Record<string, unknown>) =>
  `${JSON.stringify({ tid: 1, ph: "X", args: {}, ...event })},`;

const run = (ts: number) =>
  line({ cat: "Session", pid: 42, ts, dur: 100, name: "model_run" });

/** A GPU timestamp result; these carry the GPU's own clock, hence ts 0. */
const gpu = (name: string, ms: number) =>
  line({ cat: "Api", pid: -1, ts: 0, dur: ms * 1_000, name });

const node = (op: string, provider: string, ts: number, ms: number) =>
  line({
    cat: "Node",
    pid: 42,
    ts,
    dur: ms * 1_000,
    name: `${op}_1_kernel_time`,
    args: { op_name: op, provider },
  });

describe("parseOperationProfile", () => {
  it("averages each operator over the scans after the first run", () => {
    const profile = parseOperationProfile([
      "[",
      run(0),
      run(1_000),
      run(2_000),
      // Three runs of the same two kernels. The first run is the slow one and
      // must not reach the averages.
      gpu("a&Conv&Conv2d", 900),
      gpu("b&Relu&Relu", 900),
      gpu("a&Conv&Conv2d", 30),
      gpu("b&Relu&Relu", 2),
      gpu("a&Conv&Conv2d", 50),
      gpu("b&Relu&Relu", 4),
      "]",
    ]);
    expect(profile).toEqual({
      scans: 2,
      gpuTimed: true,
      operations: [
        { op: "Conv", site: "gpu", ms: 40, count: 1 },
        { op: "Relu", site: "gpu", ms: 3, count: 1 },
      ],
    });
  });

  it("totals every node of one operator and counts them per scan", () => {
    const { operations } = parseOperationProfile([
      run(0),
      gpu("first&Conv&Conv2d", 10),
      gpu("second&Conv&Conv2dMM", 30),
    ]);
    expect(operations).toEqual([{ op: "Conv", site: "gpu", ms: 40, count: 2 }]);
  });

  it("reads the operator from a node name that itself contains the separator", () => {
    const { operations } = parseOperationProfile([
      run(0),
      gpu("a&b&GridSample&GridSampleProgram", 5),
    ]);
    expect(operations[0].op).toBe("GridSample");
  });

  it("lists a node that ran on the CPU apart from the GPU work", () => {
    const { operations } = parseOperationProfile([
      run(0),
      run(1_000),
      // Before the second run starts, so part of the warm-up.
      node("TopK", "CPUExecutionProvider", 500, 400),
      node("TopK", "CPUExecutionProvider", 1_500, 20),
      // The GPU provider's own node events are only the time to encode the
      // work, which the timestamp results already cover properly.
      node("Conv", "WebGpuExecutionProvider", 1_600, 7),
    ]);
    expect(operations).toEqual([{ op: "TopK", site: "cpu", ms: 20, count: 1 }]);
  });

  it("reports that the GPU was not timed when no timestamp results arrive", () => {
    const profile = parseOperationProfile([
      run(0),
      node("TopK", "CPUExecutionProvider", 10, 5),
    ]);
    expect(profile.gpuTimed).toBe(false);
  });

  it("skips lines that are not events without losing the ones that are", () => {
    const { operations } = parseOperationProfile([
      "some unrelated log line",
      '{"half": ',
      run(0),
      gpu("a&Conv&Conv2d", 10),
    ]);
    expect(operations).toHaveLength(1);
  });

  it("survives a profile with nothing in it", () => {
    expect(parseOperationProfile([])).toEqual({
      scans: 1,
      gpuTimed: false,
      operations: [],
    });
  });
});
