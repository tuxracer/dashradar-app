import { describe, expect, it } from "vitest";
import { parseNodeProfile } from ".";

const run = (ts: number) =>
  JSON.stringify({ cat: "Session", pid: 1, ts, dur: 1, name: "model_run" });

const gpu = (name: string, dur: number, shapes?: string) =>
  `${JSON.stringify({
    cat: "Api",
    pid: -1,
    ts: 0,
    dur,
    name,
    args: shapes === undefined ? {} : { shapes, cache_key: "Gemm[v1]" },
  })},`;

describe("parseNodeProfile", () => {
  it("keeps node names and drops the shader-compiling first run", () => {
    const lines = [
      "[",
      gpu("/a/Gemm&Gemm&GemmProgram", 90_000),
      gpu("/b/LayerNorm&LayerNormalization&LayerNorm", 50_000),
      run(1),
      gpu("/a/Gemm&Gemm&GemmProgram", 4_000, "inputs[0] = {1024,384} "),
      gpu("/b/LayerNorm&LayerNormalization&LayerNorm", 2_000),
      run(2),
      gpu("/a/Gemm&Gemm&GemmProgram", 6_000, "inputs[0] = {1024,384} "),
      gpu("/b/LayerNorm&LayerNormalization&LayerNorm", 2_000),
      run(3),
      "]",
    ];
    const profile = parseNodeProfile(lines);
    expect(profile.scans).toBe(2);
    expect(profile.nodes).toEqual([
      expect.objectContaining({
        node: "/a/Gemm",
        op: "Gemm",
        program: "GemmProgram",
        ms: 5,
        count: 1,
        shapes: "inputs[0] = {1024,384}",
        cacheKey: "Gemm[v1]",
      }),
      expect.objectContaining({ node: "/b/LayerNorm", ms: 2 }),
    ]);
    expect(profile.totalMs).toBe(7);
    expect(profile.dispatches).toBe(2);
  });

  it("splits from the right, so a node name holding an ampersand survives", () => {
    const profile = parseNodeProfile([
      gpu("/x&y/MatMul&MatMul&MatMulProgram", 1_000),
      run(1),
    ]);
    expect(profile.nodes[0]).toMatchObject({
      node: "/x&y/MatMul",
      op: "MatMul",
    });
  });

  it("keeps unnamed nodes of one kind apart by their shapes", () => {
    const profile = parseNodeProfile([
      gpu("&Mul&Mul", 1_000, "inputs[0] = {12}"),
      gpu("&Mul&Mul", 3_000, "inputs[0] = {6}"),
      run(1),
    ]);
    expect(profile.nodes.map((row) => [row.node, row.ms])).toEqual([
      ["(unnamed)", 3],
      ["(unnamed)", 1],
    ]);
  });

  it("gives each program of one node its own row", () => {
    const profile = parseNodeProfile([
      gpu("/s/Softmax&Softmax&Transpose", 1_000),
      gpu("/s/Softmax&Softmax&Softmax", 3_000),
      run(1),
    ]);
    expect(profile.nodes.map((row) => row.program)).toEqual([
      "Softmax",
      "Transpose",
    ]);
  });

  it("reports an untimed device instead of an empty-looking profile", () => {
    const profile = parseNodeProfile(["[", run(1), run(2), "not json", "]"]);
    expect(profile.gpuTimed).toBe(false);
    expect(profile.nodes).toEqual([]);
  });

  it("caps the rows while still totalling all of them", () => {
    const lines = Array.from({ length: 200 }, (_, index) =>
      gpu(`/n${index}/Op&Op&P`, 1_000),
    );
    const profile = parseNodeProfile([...lines, run(1)]);
    expect(profile.nodes.length).toBeLessThan(200);
    expect(profile.rowCount).toBe(200);
    expect(profile.totalMs).toBeCloseTo(200);
  });
});
