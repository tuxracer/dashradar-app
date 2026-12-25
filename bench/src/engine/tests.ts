import { describe, expect, it } from "vitest";
import { ALL_FUSIONS, NO_FUSIONS, planGraph } from "./fusion";
import { lowerGraph } from "./graph";
import {
  applyMap,
  broadcastMap,
  composeMaps,
  invertMap,
  recastLevel,
  sizeOf,
  sliceMap,
  stridedOver,
  transposeMap,
  weightsOf,
} from "./indexMap";
import type { IndexMap } from "./indexMap";
import type { LazyDef, Ref } from "./graph";
import { erf, evalLazy } from "./lazyOps";
import { channelsLastWeight, foldNormIntoLinear } from "./linearWeights";
import {
  ONNX_FLOAT,
  ONNX_FLOAT16,
  ONNX_INT64,
  floatToHalf,
  halfToFloat,
  readOnnx,
  roundToHalf,
  tensorData,
} from "./onnx";

// A minimal protobuf writer, enough to build a ModelProto by hand.
const varint = (value: number | bigint): number[] => {
  let rest = BigInt.asUintN(64, BigInt(value));
  const bytes: number[] = [];
  do {
    const byte = Number(rest & 0x7fn);
    rest >>= 7n;
    bytes.push(rest > 0n ? byte | 0x80 : byte);
  } while (rest > 0n);
  return bytes;
};
const field = (number: number, payload: number[] | string): number[] => {
  const bytes =
    typeof payload === "string"
      ? [...new TextEncoder().encode(payload)]
      : payload;
  return [...varint(number * 8 + 2), ...varint(bytes.length), ...bytes];
};
const intField = (number: number, value: number): number[] => [
  ...varint(number * 8),
  ...varint(value),
];
const bytesOf = (
  array: Float32Array | BigInt64Array | Uint16Array,
): number[] => [...new Uint8Array(array.buffer)];
const tensor = (
  name: string,
  dims: number[],
  type: number,
  raw: number[],
): number[] => [
  ...dims.flatMap((dim) => intField(1, dim)),
  ...intField(2, type),
  ...field(8, name),
  ...field(9, raw),
];
const floatTensor = (name: string, dims: number[], data: number[]): number[] =>
  tensor(name, dims, ONNX_FLOAT, bytesOf(new Float32Array(data)));
const intTensor = (name: string, data: number[]): number[] =>
  tensor(
    name,
    [data.length],
    ONNX_INT64,
    bytesOf(new BigInt64Array(data.map(BigInt))),
  );
const intsAttribute = (name: string, values: number[]): number[] => [
  ...field(1, name),
  ...field(
    8,
    values.flatMap((value) => varint(value)),
  ),
  ...intField(20, 7),
];
const intAttribute = (name: string, value: number): number[] => [
  ...field(1, name),
  ...intField(3, value),
  ...intField(20, 2),
];
const node = (
  op: string,
  inputs: string[],
  outputs: string[],
  attributes: number[][] = [],
): number[] => [
  ...inputs.flatMap((input) => field(1, input)),
  ...outputs.flatMap((output) => field(2, output)),
  ...field(4, op),
  ...attributes.flatMap((attribute) => field(5, attribute)),
];
const valueInfo = (name: string, shape: number[]): number[] => [
  ...field(1, name),
  ...field(
    2,
    field(1, [
      ...intField(1, ONNX_FLOAT),
      ...field(
        2,
        shape.flatMap((dim) => field(1, intField(1, dim))),
      ),
    ]),
  ),
];
const modelBytes = (parts: {
  nodes: number[][];
  initializers: number[][];
  inputs: number[][];
  outputs: number[][];
}): Uint8Array =>
  Uint8Array.from([
    ...field(8, intField(2, 17)),
    ...field(7, [
      ...parts.nodes.flatMap((item) => field(1, item)),
      ...parts.initializers.flatMap((item) => field(5, item)),
      ...parts.inputs.flatMap((item) => field(11, item)),
      ...parts.outputs.flatMap((item) => field(12, item)),
    ]),
  ]);

/**
 * x[2,3,4] -> Transpose -> Reshape -> Gemm -> Relu, with a branch of pure
 * constants (a Slice of an initializer scaled by a Mul) added at the end.
 */
const smallModel = (): Uint8Array => {
  const weight = Array.from({ length: 5 * 3 }, (_, at) => at / 10 - 0.6);
  return modelBytes({
    nodes: [
      node("Transpose", ["x"], ["xt"], [intsAttribute("perm", [0, 2, 1])]),
      node("Reshape", ["xt", "flat"], ["rows"]),
      node("Gemm", ["rows", "w", "b"], ["lin"], [intAttribute("transB", 1)]),
      node("Relu", ["lin"], ["act"]),
      node("Slice", ["table", "from", "to", "axis"], ["row"]),
      node("Mul", ["row", "two"], ["offset"]),
      node("Add", ["act", "offset"], ["y"]),
    ],
    initializers: [
      intTensor("flat", [-1, 3]),
      floatTensor("w", [5, 3], weight),
      floatTensor("b", [5], [1, 2, 3, 4, 5]),
      floatTensor("table", [2, 5], [0, 1, 2, 3, 4, 10, 11, 12, 13, 14]),
      intTensor("from", [1]),
      intTensor("to", [9_007_199_254_740_991]),
      intTensor("axis", [0]),
      floatTensor("two", [], [2]),
    ],
    inputs: [valueInfo("x", [2, 3, 4])],
    outputs: [valueInfo("y", [8, 5])],
  });
};

describe("readOnnx", () => {
  it("reads nodes, attributes, shapes and initializer bytes", () => {
    const model = readOnnx(smallModel());
    expect(model.opset).toBe(17);
    expect(model.nodes.map((item) => item.opType)).toEqual([
      "Transpose",
      "Reshape",
      "Gemm",
      "Relu",
      "Slice",
      "Mul",
      "Add",
    ]);
    expect(model.nodes[0].attributes.perm).toEqual({
      kind: "ints",
      value: [0, 2, 1],
    });
    expect(model.nodes[2].attributes.transB).toEqual({ kind: "int", value: 1 });
    expect(model.inputs).toEqual([
      { name: "x", elemType: ONNX_FLOAT, shape: [2, 3, 4] },
    ]);
    const weight = model.initializers.get("w");
    expect(weight?.dims).toEqual([5, 3]);
    expect(tensorData(weight!)[4]).toBeCloseTo(-0.2);
  });

  it("keeps the sign of a negative int64 and clamps one past 32 bits", () => {
    const model = readOnnx(smallModel());
    expect([...tensorData(model.initializers.get("flat")!)]).toEqual([-1, 3]);
    expect(tensorData(model.initializers.get("to")!)[0]).toBe(2 ** 31 - 1);
  });

  it("decodes half floats, from raw bytes or from int32_data", () => {
    const values = [0, 1, -2.5, 65_504, 2 ** -24, 0.1];
    const bits = values.map(floatToHalf);
    const raw = tensor(
      "h",
      [values.length],
      ONNX_FLOAT16,
      bytesOf(Uint16Array.from(bits)),
    );
    const typed = [
      ...intField(1, values.length),
      ...intField(2, ONNX_FLOAT16),
      ...field(8, "t"),
      ...field(
        5,
        bits.flatMap((bit) => varint(bit)),
      ),
    ];
    const model = readOnnx(
      modelBytes({
        nodes: [],
        initializers: [raw, typed],
        inputs: [],
        outputs: [],
      }),
    );
    const expected = values.map((value) => halfToFloat(floatToHalf(value)));
    expect([...tensorData(model.initializers.get("h")!)]).toEqual(expected);
    expect([...tensorData(model.initializers.get("t")!)]).toEqual(expected);
    expect(expected.slice(0, 5)).toEqual(values.slice(0, 5));
  });
});

describe("half float encoding", () => {
  it("rounds to nearest even and saturates to infinity", () => {
    // 1 + 2^-11 is exactly halfway between two halves; the even one is 1.
    expect(halfToFloat(floatToHalf(1 + 2 ** -11))).toBe(1);
    expect(halfToFloat(floatToHalf(1 + 3 * 2 ** -11))).toBe(1 + 2 ** -9);
    expect(halfToFloat(floatToHalf(1e6))).toBe(Infinity);
    expect(halfToFloat(floatToHalf(-1e-10))).toBe(-0);
  });

  it("round-trips every finite half", () => {
    for (let bits = 0; bits < 0x7c00; bits += 1) {
      expect(floatToHalf(halfToFloat(bits))).toBe(bits);
    }
  });
});

/** Every element of a map, by brute force. */
const table = (map: IndexMap, count: number): number[] =>
  Array.from({ length: count }, (_, index) => applyMap(map, index));

describe("index maps", () => {
  const shape = [4, 6, 10];

  it("composes a slice of a transpose of a reshape into one strided level", () => {
    // [4,6,10] viewed as [4,3,2,10], transposed to [4,2,3,10], then rows 1..3.
    const split = [4, 3, 2, 10];
    const transposed = transposeMap(split, [0, 2, 1, 3]);
    const swapped = [4, 2, 3, 10];
    const sliced = sliceMap(swapped, 0, 1, 2, 2);
    const map = composeMaps(sliced, swapped, transposed);
    expect(map).toHaveLength(1);
    const expected = table(sliced, 2 * 2 * 3 * 10).map((index) =>
      applyMap(transposed, index),
    );
    expect(table(map, expected.length)).toEqual(expected);
    const strided = stridedOver(map, [2, 2, 3, 10]);
    expect(strided).toEqual({ offset: 60, strides: [120, 10, 20, 1] });
    expect(sizeOf(shape)).toBe(240);
  });

  it("keeps two levels when a reshape cuts across transposed axes, and still maps right", () => {
    const transposed = transposeMap(shape, [2, 0, 1]);
    // Reading the [10,4,6] result as [20,12] splits it where no axis ends.
    const sliced = sliceMap([20, 12], 1, 3, 1, 5);
    const map = composeMaps(sliced, [20, 12], transposed);
    expect(stridedOver(map, [20, 5])).toBeNull();
    const expected = table(sliced, 100).map((index) =>
      applyMap(transposed, index),
    );
    expect(table(map, 100)).toEqual(expected);
  });

  it("merges a broadcast into the view under it", () => {
    const column = sliceMap(shape, 2, 7, 1, 1);
    const broadcast = broadcastMap([4, 6, 1], [3, 4, 6, 5]);
    const map = composeMaps(broadcast, [4, 6, 1], column);
    expect(stridedOver(map, [3, 4, 6, 5])).toEqual({
      offset: 7,
      strides: [0, 60, 10, 0],
    });
  });

  it("recasts a level only where the new digits stay affine", () => {
    const [level] = transposeMap([2, 3, 4], [1, 0, 2]);
    // Splitting the trailing axis is fine; merging the two swapped ones is not.
    expect(recastLevel(level, [3, 2, 2, 2])?.strides).toEqual([4, 12, 2, 1]);
    expect(recastLevel(level, [6, 4])).toBeNull();
    const identity = {
      dims: [2, 3, 4],
      strides: weightsOf([2, 3, 4]),
      offset: 0,
    };
    expect(recastLevel(identity, [6, 4])?.strides).toEqual([4, 1]);
  });

  it("inverts transposes and refuses anything that drops elements", () => {
    const map = composeMaps(
      transposeMap([10, 4, 6], [1, 2, 0]),
      [10, 4, 6],
      transposeMap(shape, [2, 0, 1]),
    );
    const inverse = invertMap(map);
    expect(inverse).not.toBeNull();
    const forward = table(map, 240);
    expect(forward.map((index) => applyMap(inverse!, index))).toEqual(
      Array.from({ length: 240 }, (_, index) => index),
    );
    expect(invertMap(sliceMap(shape, 0, 1, 1, 2))).toBeNull();
    expect(invertMap(broadcastMap([1, 6, 10], shape))).toBeNull();
  });
});

describe("lowerGraph", () => {
  it("infers shapes through views and folds what does not depend on the input", () => {
    const graph = lowerGraph(readOnnx(smallModel()));
    const named = (name: string) =>
      graph.values.find((value) => value.name === name)!;
    expect(named("xt").shape).toEqual([2, 4, 3]);
    expect(named("rows").shape).toEqual([8, 3]);
    expect(named("lin").shape).toEqual([8, 5]);
    expect(named("y").shape).toEqual([8, 5]);
    // Slice then Mul of initializers is a constant: row 1 of the table, doubled.
    expect(named("row").shape).toEqual([1, 5]);
    expect([...named("offset").data!]).toEqual([20, 22, 24, 26, 28]);
    expect(named("offset").def).toBeUndefined();
    expect(named("act").data).toBeUndefined();
  });

  it("plans one dispatch per node without fusion and one in all with it", () => {
    const kinds = (fusions: typeof ALL_FUSIONS) =>
      planGraph(lowerGraph(readOnnx(smallModel())), fusions).steps.map(
        (step) => step.kind,
      );
    // Transpose, Gemm, Relu, Add: the Reshape is free and the rest is constant.
    expect(kinds(NO_FUSIONS)).toEqual(["map", "linear", "map", "map"]);
    // The transposed read is not strided along the linear's rows, so it is
    // copied out once; the activation and the add ride in the linear.
    const fused = planGraph(lowerGraph(readOnnx(smallModel())), ALL_FUSIONS);
    expect(fused.steps.map((step) => step.kind)).toEqual(["map", "linear"]);
    expect(fused.steps[1].nodes).toBe(3);
  });
});

/**
 * One pre-norm transformer block on [4, 8] tokens, spelled the way the export
 * spells it: separate q, k and v Gemms, a scaled q, GELU as five nodes.
 */
const blockModel = (): Uint8Array => {
  const ramp = (count: number, seed: number): number[] =>
    Array.from({ length: count }, (_, at) => Math.sin(seed + at));
  const gemm = (name: string, input: string, output: string): number[] =>
    node(
      "Gemm",
      [input, `${name}.w`, `${name}.b`],
      [output],
      [intAttribute("transB", 1)],
    );
  const linears = ["q", "k", "v", "proj", "fc2"].flatMap((name, at) => [
    floatTensor(
      `${name}.w`,
      [8, name === "fc2" ? 16 : 8],
      ramp(name === "fc2" ? 128 : 64, at),
    ),
    floatTensor(`${name}.b`, [8], ramp(8, at + 10)),
  ]);
  return modelBytes({
    nodes: [
      node("LayerNormalization", ["x", "n1.g", "n1.b"], ["n1"]),
      gemm("q", "n1", "q"),
      gemm("k", "n1", "k"),
      gemm("v", "n1", "v"),
      node("Mul", ["q", "scale"], ["qs"]),
      node("Transpose", ["k"], ["kt"], [intsAttribute("perm", [1, 0])]),
      node("MatMul", ["qs", "kt"], ["scores"]),
      node("Softmax", ["scores"], ["probs"]),
      node("MatMul", ["probs", "v"], ["mixed"]),
      gemm("proj", "mixed", "attended"),
      node("Add", ["attended", "x"], ["mid"]),
      node("LayerNormalization", ["mid", "n2.g", "n2.b"], ["n2"]),
      node(
        "Gemm",
        ["n2", "fc1.w", "fc1.b"],
        ["h"],
        [intAttribute("transB", 1)],
      ),
      node("Div", ["h", "root2"], ["h1"]),
      node("Erf", ["h1"], ["h2"]),
      node("Add", ["h2", "one"], ["h3"]),
      node("Mul", ["h", "h3"], ["h4"]),
      node("Mul", ["h4", "half"], ["h5"]),
      gemm("fc2", "h5", "h6"),
      node("Add", ["h6", "mid"], ["y"]),
    ],
    initializers: [
      ...linears,
      floatTensor("fc1.w", [16, 8], ramp(128, 7)),
      floatTensor("fc1.b", [16], ramp(16, 8)),
      ...["n1", "n2"].flatMap((name) => [
        floatTensor(`${name}.g`, [8], ramp(8, 20)),
        floatTensor(`${name}.b`, [8], ramp(8, 21)),
      ]),
      floatTensor("scale", [1], [0.5]),
      floatTensor("root2", [], [Math.SQRT2]),
      floatTensor("one", [], [1]),
      floatTensor("half", [], [0.5]),
    ],
    inputs: [valueInfo("x", [4, 8])],
    outputs: [valueInfo("y", [4, 8])],
  });
};

describe("planGraph on a transformer block", () => {
  const plan = (fusions: typeof ALL_FUSIONS) =>
    planGraph(lowerGraph(readOnnx(blockModel())), fusions);

  it("runs one kernel per node that computes something when nothing is fused", () => {
    // Twenty nodes, all of them arithmetic.
    expect(plan(NO_FUSIONS).steps).toHaveLength(20);
  });

  it("fuses the block down to seven dispatches", () => {
    const fused = plan(ALL_FUSIONS);
    expect(fused.steps.map((step) => step.kind)).toEqual([
      "normStats",
      "linear",
      "attention",
      "linear",
      "normStats",
      "linear",
      "linear",
    ]);
    // q, k and v became one linear of 24 outputs reading the un-normalized input.
    const merged = fused.graph.values[fused.steps[1].source];
    expect(merged.shape).toEqual([4, 24]);
    expect(merged.def).toMatchObject({
      kind: "linear",
      outputs: 24,
      x: { v: 0 },
    });
    // The scale on q moved into the attention kernel.
    expect(fused.graph.values[fused.steps[2].source].def).toMatchObject({
      scale: 0.5,
    });
    // GELU and both residual adds ride in their linears, and every node is accounted for.
    expect(fused.steps[5].nodes).toBe(6);
    expect(fused.steps.reduce((sum, step) => sum + step.nodes, 0)).toBe(20);
  });

  it("keeps the score matrix as its own dispatch when asked", () => {
    const kinds = plan({ ...ALL_FUSIONS, attentionScores: false }).steps.map(
      (step) => step.kind,
    );
    expect(kinds.slice(2, 4)).toEqual(["matmul", "softmaxMatmul"]);
  });

  it("hands the second norm's statistics to the linear ahead of it when asked", () => {
    const kinds = plan({ ...ALL_FUSIONS, statsInline: true }).steps.map(
      (step) => step.kind,
    );
    expect(kinds.filter((kind) => kind === "normStats")).toHaveLength(1);
    expect(kinds).toHaveLength(6);
  });

  it("leaves LayerNorms and separate linears in place when those fusions are off", () => {
    const kinds = plan({
      ...ALL_FUSIONS,
      linearMerge: false,
      normFold: false,
    }).steps.map((step) => step.kind);
    expect(kinds.filter((kind) => kind === "layerNorm")).toHaveLength(2);
    expect(kinds.filter((kind) => kind === "linear")).toHaveLength(6);
  });
});

describe("foldNormIntoLinear", () => {
  it("matches LayerNorm followed by the linear", () => {
    const inputs = 6;
    const outputs = 3;
    const seeded = (seed: number) => (at: number) =>
      Math.sin(seed + at * 1.7) * 2;
    const weight = Float32Array.from({ length: inputs * outputs }, (_, at) =>
      seeded(1)(at),
    );
    const bias = Float32Array.from({ length: outputs }, (_, at) =>
      seeded(2)(at),
    );
    const gamma = Float32Array.from({ length: inputs }, (_, at) =>
      seeded(3)(at),
    );
    const beta = Float32Array.from({ length: inputs }, (_, at) =>
      seeded(4)(at),
    );
    const x = Array.from({ length: inputs }, (_, at) => seeded(5)(at) + 3);
    const mean = x.reduce((sum, value) => sum + value, 0) / inputs;
    const variance =
      x.reduce((sum, value) => sum + (value - mean) ** 2, 0) / inputs;
    const scale = 1 / Math.sqrt(variance + 1e-6);
    const normed = x.map(
      (value, k) => (value - mean) * scale * gamma[k] + beta[k],
    );
    const folded = foldNormIntoLinear(weight, bias, gamma, beta);
    for (let o = 0; o < outputs; o += 1) {
      const plain = normed.reduce(
        (sum, value, k) => sum + weight[o * inputs + k] * value,
        bias[o],
      );
      const dot = x.reduce(
        (sum, value, k) => sum + folded.weight[o * inputs + k] * value,
        0,
      );
      expect(
        scale * dot - scale * mean * folded.rowSums[o] + folded.bias[o],
      ).toBeCloseTo(plain, 4);
    }
  });

  it("takes the row sums from the weights as stored, so a constant row still cancels", () => {
    // Half floats cannot hold 0.1, so W' x and mean * rowSums disagree unless
    // the sums are of the rounded weights.
    const weight = Float32Array.from(
      { length: 64 },
      (_, at) => 0.1 + at / 1000,
    );
    const gamma = new Float32Array(64).fill(1);
    const folded = foldNormIntoLinear(
      weight,
      null,
      gamma,
      new Float32Array(64),
      roundToHalf,
    );
    const constantRow = 1000;
    const dot = folded.weight.reduce(
      (sum, value) => sum + value * constantRow,
      0,
    );
    expect(dot - constantRow * folded.rowSums[0]).toBeCloseTo(0, 2);
    const unrounded = foldNormIntoLinear(
      weight,
      null,
      gamma,
      new Float32Array(64),
    );
    expect(Math.abs(dot - constantRow * unrounded.rowSums[0])).toBeGreaterThan(
      0.01,
    );
  });

  it("treats a missing bias as zero", () => {
    const folded = foldNormIntoLinear(
      Float32Array.of(1, 2),
      null,
      Float32Array.of(3, 4),
      Float32Array.of(5, 6),
    );
    expect([...folded.weight]).toEqual([3, 8]);
    expect([...folded.rowSums]).toEqual([11]);
    expect([...folded.bias]).toEqual([17]);
  });
});

describe("channelsLastWeight", () => {
  it("moves channels innermost without losing a tap", () => {
    const dims = [2, 3, 2, 2];
    const weight = Float32Array.from({ length: sizeOf(dims) }, (_, at) => at);
    const moved = channelsLastWeight(weight, dims);
    // Output 1, channel 2, tap (1, 0) sits at [1][1][0][2] afterwards.
    expect(moved[(1 * 4 + 2) * 3 + 2]).toBe(weight[(1 * 3 + 2) * 4 + 2]);
    expect([...moved].sort((a, b) => a - b)).toEqual([...weight]);
  });
});

describe("evalLazy", () => {
  const tensors: number[][] = [
    [1, 2, 3, 4, 5, 6],
    [10, 20, 30],
    [2, 0, 1, 1, 2, 0],
  ];
  const read = (ref: Ref, at: number): number =>
    tensors[ref.v][applyMap(ref.map, at)];
  const ref = (v: number, shape: number[], map: IndexMap = []): Ref => ({
    v,
    map,
    shape,
  });
  const all = (def: LazyDef, shape: number[]): number[] =>
    Array.from({ length: sizeOf(shape) }, (_, index) =>
      evalLazy(def, shape, index, read),
    );

  it("concatenates along an inner axis, reading a sliced input in place", () => {
    const def: LazyDef = {
      kind: "concat",
      axis: 1,
      args: [ref(0, [2, 3]), ref(1, [2, 1], sliceMap([1, 3], 1, 1, 1, 2))],
    };
    expect(all(def, [2, 4])).toEqual([1, 2, 3, 20, 4, 5, 6, 30]);
  });

  it("reduces over the trailing axis a transposed ref presents", () => {
    const columns = ref(0, [3, 2], transposeMap([2, 3], [1, 0]));
    expect(all({ kind: "reduce", op: "sum", arg: columns }, [3])).toEqual([
      5, 7, 9,
    ]);
    expect(
      all({ kind: "reduce", op: "max", arg: ref(0, [2, 3]) }, [2]),
    ).toEqual([3, 6]);
    expect(
      all({ kind: "reduce", op: "mean", arg: ref(0, [2, 3]) }, [2]),
    ).toEqual([2, 5]);
  });

  it("gathers elements along either axis", () => {
    const rows: LazyDef = {
      kind: "gatherElements",
      axis: 1,
      data: ref(0, [2, 3]),
      index: ref(2, [2, 3]),
    };
    expect(all(rows, [2, 3])).toEqual([3, 1, 2, 5, 6, 4]);
    // Along axis 0 the index picks the row: the last row of indices is [1, 0, 1].
    tensors[2] = [0, 0, 0, 1, 0, 1];
    const down: LazyDef = {
      kind: "gatherElements",
      axis: 0,
      data: ref(0, [2, 3]),
      index: ref(2, [1, 3], sliceMap([2, 3], 0, 1, 1, 1)),
    };
    expect(all(down, [1, 3])).toEqual([4, 2, 6]);
  });

  it("normalizes each row of an inline softmax", () => {
    const out = all({ kind: "softmaxInline", x: ref(0, [2, 3]) }, [2, 3]);
    expect(out[0] + out[1] + out[2]).toBeCloseTo(1, 12);
    expect(out[5] / out[4]).toBeCloseTo(Math.E, 10);
    expect(out[3]).toBeCloseTo(out[0], 12);
  });
});

describe("erf", () => {
  it("stays within the approximation's stated error", () => {
    const known: [number, number][] = [
      [0, 0],
      [0.5, 0.520_499_877_8],
      [1, 0.842_700_792_9],
      [-2, -0.995_322_265],
      [3.5, 0.999_999_257],
    ];
    for (const [x, expected] of known) {
      expect(Math.abs(erf(x) - expected)).toBeLessThan(2e-7);
    }
  });
});
