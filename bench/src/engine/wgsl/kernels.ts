import { convRunsAlongWidth } from "../graph";
import type { ConvDef, LinearDef, RowDef } from "../graph";
import { sizeOf } from "../indexMap";
import { channelsLastWeight, foldNormIntoLinear } from "../linearWeights";
import type { Kernel, Shader } from "./types";

/** `dispatchWorkgroups` refuses more than this per dimension by default. */
export const MAX_DISPATCH = 65_535;

type Extras = {
  /** Shape of the kernel's own result, before any folded chain reorders it. */
  shape: readonly number[];
  bindOut: (id: number) => string;
  /** WGSL element type of a value's buffer. */
  typeOf: (id: number) => string;
  out: number;
};

type RowKernel<K extends RowDef["kind"]> = (
  shader: Shader,
  def: Extract<RowDef, { kind: K }>,
  extras: Extras,
) => Kernel;

const range = (count: number): number[] =>
  Array.from({ length: count }, (_, at) => at);

/** Outputs computed per invocation: four share every operand load, one is the plain form. */
const tileOf = (shader: Shader, option: string, outputs: number): number =>
  shader.option(option, "tile4") === "tile4" && outputs % 4 === 0 ? 4 : 1;

/**
 * A dot product of `count` terms as WGSL statements adding into `acc[lane]`.
 * `left(lane)` and `right` return loaders given a scalar offset and whether
 * four elements are wanted; the "naive" variant asks for one at a time.
 */
const dotLoop = (
  shader: Shader,
  option: string,
  count: number,
  lanes: number,
  left: (lane: number, k: string, four: boolean) => string,
  right: (k: string, four: boolean) => string,
): string => {
  const wide = shader.option(option, "tile4") !== "naive" && count % 4 === 0;
  const step = wide ? 4 : 1;
  const product = (lane: number): string =>
    wide
      ? shader.dot4(left(lane, "k", true), "r")
      : `${left(lane, "k", false)} * r`;
  return [
    `for (var k = 0u; k < ${count}u; k += ${step}u) {`,
    `let r = ${right("k", wide)};`,
    ...range(lanes).map((lane) => `a${lane} += ${product(lane)};`),
    "}",
  ].join("\n");
};

const accumulators = (lanes: number): string =>
  range(lanes)
    .map((lane) => `var a${lane} = 0.0;`)
    .join(" ");

/**
 * y = W x + b for every row, optionally with a LayerNorm folded in ahead of it
 * and row statistics collected behind it. An invocation computes a tile of
 * `across` outputs for `down` rows at once, so each operand load feeds several
 * dot products; the variants only change the tile.
 */
const linear: RowKernel<"linear"> = (shader, def: LinearDef, extras) => {
  const { inputs, outputs } = def;
  const last = def.x.shape.length - 1;
  const x = shader.hot(def.x, last);
  const rows = sizeOf(def.x.shape) / inputs;
  const variant = shader.option("linear", "tile4");
  const across =
    variant !== "vec4" && variant !== "naive" && outputs % 4 === 0 ? 4 : 1;
  const down =
    variant === "tile4x4" &&
    across === 4 &&
    rows % 4 === 0 &&
    def.rowStats === undefined
      ? 4
      : 1;
  const wide = variant !== "naive" && inputs % 4 === 0;
  const prepared =
    def.norm === undefined
      ? { weight: def.weight, bias: def.bias, rowSums: null }
      : foldNormIntoLinear(
          def.weight,
          def.bias,
          def.norm.gamma,
          def.norm.beta,
          shader.stored,
        );
  const weight = shader.data(prepared.weight, "S", inputs % 4 === 0);
  // One small f32 buffer: biases first, then the row sums a folded norm needs.
  const constants = new Float32Array(outputs * 2);
  constants.set(prepared.bias ?? [], 0);
  constants.set(prepared.rowSums ?? [], outputs);
  const needsConstants = prepared.bias !== null || prepared.rowSums !== null;
  const aux = needsConstants ? shader.data(constants, "f32", false) : "";
  const stats =
    def.norm === undefined
      ? null
      : shader.hot({ v: def.norm.stats, map: [], shape: [rows, 2] }, 1, false);
  const step = x.strides[last];
  const lead = def.x.shape.slice(0, last);
  const head = range(down).flatMap((row) => [
    `let r${row} = r + ${row}u;`,
    `let xb${row} = ${shader.base(lead, x.strides.slice(0, last), x.offset, `r${row}`)};`,
    stats === null
      ? ""
      : `let mean${row} = ${shader.load1(stats, `r${row} * 2u`)}; let scale${row} = ${shader.load1(stats, `r${row} * 2u + 1u`)};`,
  ]);
  const cells = range(down).flatMap((row) =>
    range(across).map((lane) => [row, lane]),
  );
  const finish = ([row, lane]: number[]): string => {
    const o = `(o + ${lane}u)`;
    const acc = `a${row}_${lane}`;
    const normed =
      stats === null
        ? acc
        : `scale${row} * (${acc} - mean${row} * ${aux}[${outputs}u + ${o}])`;
    const biased = prepared.bias === null ? normed : `${normed} + ${aux}[${o}]`;
    return `let y${row}_${lane} = emit(r${row} * ${outputs}u + ${o}, ${biased});`;
  };
  const load = (
    operand: typeof x | string,
    index: string,
    stride: number,
  ): string =>
    wide ? shader.load4(operand, index, stride) : shader.load1(operand, index);
  const tileBody = [
    cells.map(([row, lane]) => `var a${row}_${lane} = 0.0;`).join(" "),
    `for (var k = 0u; k < ${inputs}u; k += ${wide ? 4 : 1}u) {`,
    ...range(down).map(
      (row) => `let x${row} = ${load(x, `xb${row} + k * ${step}u`, step)};`,
    ),
    ...range(across).map(
      (lane) =>
        `let w${lane} = ${load(weight, `(o + ${lane}u) * ${inputs}u + k`, 1)};`,
    ),
    ...cells.map(
      ([row, lane]) =>
        `a${row}_${lane} += ${wide ? shader.dot4(`w${lane}`, `x${row}`) : `w${lane} * x${row}`};`,
    ),
    "}",
    ...cells.map(finish),
  ];
  if (def.rowStats === undefined) {
    const tiles = outputs / across;
    const body = [
      `let r = (g / ${tiles}u) * ${down}u;`,
      `let o = (g % ${tiles}u) * ${across}u;`,
      ...head,
      ...tileBody,
    ].join("\n");
    return { body, invocations: (rows / down) * tiles };
  }
  // One invocation per row, so the row's statistics can be summed as it is
  // written. Deviations are taken from the row's first element: summing raw
  // squares would cancel badly on a row whose mean dwarfs its spread.
  const statsOut = extras.bindOut(def.rowStats.value);
  const body = [
    "let r = g;",
    ...head,
    "var pivot = 0.0; var sum = 0.0; var squares = 0.0;",
    `for (var o = 0u; o < ${outputs}u; o += ${across}u) {`,
    ...tileBody,
    "if (o == 0u) { pivot = y0_0; }",
    ...range(across).map(
      (lane) => `{ let d = y0_${lane} - pivot; sum += d; squares += d * d; }`,
    ),
    "}",
    `let shift = sum / ${outputs}.0;`,
    `${statsOut}[r * 2u] = pivot + shift;`,
    `${statsOut}[r * 2u + 1u] = inverseSqrt(max(squares / ${outputs}.0 - shift * shift, 0.0) + ${def.rowStats.epsilon});`,
  ].join("\n");
  return { body, invocations: rows };
};

const matmul: RowKernel<"matmul"> = (shader, def) => {
  const rank = def.a.shape.length;
  const batchDims = def.a.shape.slice(0, rank - 2);
  const [m, inner] = def.a.shape.slice(rank - 2);
  const n = def.b.shape[rank - 1];
  const a = shader.hot(def.a, rank - 1);
  const b = shader.hot(def.b, rank - 2);
  const tile = tileOf(shader, "matmul", n);
  const aStep = a.strides[rank - 1];
  const bStep = b.strides[rank - 2];
  const body = [
    `let row = g / ${n / tile}u;`,
    `let n = (g % ${n / tile}u) * ${tile}u;`,
    `let ab = ${shader.base(def.a.shape.slice(0, rank - 1), a.strides.slice(0, rank - 1), a.offset, "row")};`,
    `let bb = ${shader.base(batchDims, b.strides.slice(0, rank - 2), b.offset, `(row / ${m}u)`)} + n * ${b.strides[rank - 1]}u;`,
    accumulators(tile),
    dotLoop(
      shader,
      "matmul",
      inner,
      tile,
      (lane, k, four) => {
        const index = `bb + ${lane * b.strides[rank - 1]}u + ${k} * ${bStep}u`;
        return four ? shader.load4(b, index, bStep) : shader.load1(b, index);
      },
      (k, four) =>
        four
          ? shader.load4(a, `ab + ${k} * ${aStep}u`, aStep)
          : shader.load1(a, `ab + ${k} * ${aStep}u`),
    ),
    ...range(tile).map(
      (lane) => `emit(row * ${n}u + n + ${lane}u, a${lane} * ${def.alpha});`,
    ),
  ].join("\n");
  return { body, invocations: sizeOf(batchDims) * m * (n / tile) };
};

/** Largest finite f32, negated: the starting point of a running maximum. */
const LOWEST = "-3.4028234e38";

const softmax: RowKernel<"softmax"> = (shader, def) => {
  const last = def.x.shape.length - 1;
  const count = def.x.shape[last];
  const x = shader.hot(def.x, last, false);
  const at = (j: string): string =>
    shader.load1(x, `xb + ${j} * ${x.strides[last]}u`);
  const body = [
    `let xb = ${shader.base(def.x.shape.slice(0, last), x.strides.slice(0, last), x.offset, "g")};`,
    `var top = ${LOWEST};`,
    `for (var j = 0u; j < ${count}u; j++) { top = max(top, ${at("j")}); }`,
    "var sum = 0.0;",
    `for (var j = 0u; j < ${count}u; j++) { sum += exp(${at("j")} - top); }`,
    `for (var j = 0u; j < ${count}u; j++) { emit(g * ${count}u + j, exp(${at("j")} - top) / sum); }`,
  ].join("\n");
  return { body, invocations: sizeOf(def.x.shape) / count };
};

/**
 * Softmax over a row of scores and the weighted sum it selects, in one
 * invocation per row: the probabilities are never written anywhere.
 */
const softmaxMatmul: RowKernel<"softmaxMatmul"> = (shader, def) => {
  const rank = def.scores.shape.length;
  const batchDims = def.scores.shape.slice(0, rank - 2);
  const [m, count] = def.scores.shape.slice(rank - 2);
  const width = def.v.shape[rank - 1];
  const s = shader.hot(def.scores, rank - 1, false);
  const v = shader.hot(def.v, rank - 1);
  const wide =
    width % 4 === 0 && shader.option("attention", "vec4") !== "naive";
  const lanes = wide ? width / 4 : width;
  const score = shader.load1(s, `sb + j * ${s.strides[rank - 1]}u`);
  const vStep = v.strides[rank - 1];
  const vIndex = `vb + j * ${v.strides[rank - 2]}u + c * ${(wide ? 4 : 1) * vStep}u`;
  const body = [
    `let sb = ${shader.base(def.scores.shape.slice(0, rank - 1), s.strides.slice(0, rank - 1), s.offset, "g")};`,
    `let vb = ${shader.base(batchDims, v.strides.slice(0, rank - 2), v.offset, `(g / ${m}u)`)};`,
    `var top = ${LOWEST};`,
    `for (var j = 0u; j < ${count}u; j++) { top = max(top, ${score}); }`,
    `var acc: array<${wide ? "vec4<f32>" : "f32"}, ${lanes}>;`,
    "var sum = 0.0;",
    `for (var j = 0u; j < ${count}u; j++) {`,
    `let e = exp(${score} - top);`,
    "sum += e;",
    `for (var c = 0u; c < ${lanes}u; c++) { acc[c] += e * ${wide ? `vec4<f32>(${shader.load4(v, vIndex, vStep)})` : shader.load1(v, vIndex)}; }`,
    "}",
    `let scale = ${def.alpha} / sum;`,
    `for (var c = 0u; c < ${lanes}u; c++) {`,
    wide
      ? range(4)
          .map(
            (lane) =>
              `emit(g * ${width}u + c * 4u + ${lane}u, acc[c][${lane}] * scale);`,
          )
          .join(" ")
      : `emit(g * ${width}u + c, acc[c] * scale);`,
    "}",
  ].join("\n");
  return { body, invocations: sizeOf(batchDims) * m };
};

/**
 * Scores, softmax and the weighted sum in one pass over the keys. The softmax
 * is a running one: when a score beats the maximum so far, what has been
 * summed is scaled down to the new maximum, so no row of scores is ever held.
 */
const attention: RowKernel<"attention"> = (shader, def) => {
  const rank = def.q.shape.length;
  const batchDims = def.q.shape.slice(0, rank - 2);
  const [m, inner] = def.q.shape.slice(rank - 2);
  const count = def.k.shape[rank - 1];
  const width = def.v.shape[rank - 1];
  const q = shader.hot(def.q, rank - 1);
  const k = shader.hot(def.k, rank - 2);
  const v = shader.hot(def.v, rank - 1);
  const qStep = q.strides[rank - 1];
  const kStep = k.strides[rank - 2];
  const vStep = v.strides[rank - 1];
  const body = [
    `let qb = ${shader.base(def.q.shape.slice(0, rank - 1), q.strides.slice(0, rank - 1), q.offset, "g")};`,
    `let kb = ${shader.base(batchDims, k.strides.slice(0, rank - 2), k.offset, `(g / ${m}u)`)};`,
    `let vb = ${shader.base(batchDims, v.strides.slice(0, rank - 2), v.offset, `(g / ${m}u)`)};`,
    `var query: array<vec4<f32>, ${inner / 4}>;`,
    `for (var c = 0u; c < ${inner / 4}u; c++) { query[c] = vec4<f32>(${shader.load4(q, `qb + c * ${4 * qStep}u`, qStep)}); }`,
    `var acc: array<vec4<f32>, ${width / 4}>;`,
    `var top = ${LOWEST};`,
    "var sum = 0.0;",
    `for (var j = 0u; j < ${count}u; j++) {`,
    `let kj = kb + j * ${k.strides[rank - 1]}u;`,
    "var s = 0.0;",
    `for (var c = 0u; c < ${inner / 4}u; c++) { s += ${shader.dot4("query[c]", shader.load4(k, `kj + c * ${4 * kStep}u`, kStep))}; }`,
    `s *= ${def.scale};`,
    "if (s > top) {",
    "let shrink = exp(top - s);",
    "sum *= shrink;",
    `for (var c = 0u; c < ${width / 4}u; c++) { acc[c] *= shrink; }`,
    "top = s;",
    "}",
    "let e = exp(s - top);",
    "sum += e;",
    `let vj = vb + j * ${v.strides[rank - 2]}u;`,
    `for (var c = 0u; c < ${width / 4}u; c++) { acc[c] += e * vec4<f32>(${shader.load4(v, `vj + c * ${4 * vStep}u`, vStep)}); }`,
    "}",
    `let scale = ${def.alpha} / sum;`,
    `for (var c = 0u; c < ${width / 4}u; c++) {`,
    range(4)
      .map(
        (lane) =>
          `emit(g * ${width}u + c * 4u + ${lane}u, acc[c][${lane}] * scale);`,
      )
      .join(" "),
    "}",
  ].join("\n");
  return { body, invocations: sizeOf(batchDims) * m };
};

/** Mean and inverse standard deviation of one row, as WGSL leaving `mean` and `scale` in scope. */
const rowStats = (
  at: (k: string) => string,
  count: number,
  epsilon: number,
): string =>
  [
    "var total = 0.0;",
    `for (var k = 0u; k < ${count}u; k++) { total += ${at("k")}; }`,
    `let mean = total / ${count}.0;`,
    "var spread = 0.0;",
    `for (var k = 0u; k < ${count}u; k++) { let d = ${at("k")} - mean; spread += d * d; }`,
    `let scale = inverseSqrt(spread / ${count}.0 + ${epsilon});`,
  ].join("\n");

/** One invocation per row and plain loops: no shared memory, no barriers. */
const layerNorm: RowKernel<"layerNorm"> = (shader, def) => {
  const last = def.x.shape.length - 1;
  const count = def.x.shape[last];
  const x = shader.hot(def.x, last, false);
  const constants = new Float32Array(count * 2);
  constants.set(def.gamma, 0);
  constants.set(def.beta, count);
  const aux = shader.data(constants, "f32", false);
  const at = (k: string): string =>
    shader.load1(x, `xb + ${k} * ${x.strides[last]}u`);
  const body = [
    `let xb = ${shader.base(def.x.shape.slice(0, last), x.strides.slice(0, last), x.offset, "g")};`,
    rowStats(at, count, def.epsilon),
    `for (var k = 0u; k < ${count}u; k++) {`,
    `emit(g * ${count}u + k, (${at("k")} - mean) * scale * ${aux}[k] + ${aux}[${count}u + k]);`,
    "}",
  ].join("\n");
  return { body, invocations: sizeOf(def.x.shape) / count };
};

const normStats: RowKernel<"normStats"> = (shader, def, extras) => {
  const last = def.x.shape.length - 1;
  const count = def.x.shape[last];
  const x = shader.hot(def.x, last, false);
  const out = extras.bindOut(extras.out);
  const at = (k: string): string =>
    shader.load1(x, `xb + ${k} * ${x.strides[last]}u`);
  const body = [
    `let xb = ${shader.base(def.x.shape.slice(0, last), x.strides.slice(0, last), x.offset, "g")};`,
    rowStats(at, count, def.epsilon),
    `${out}[g * 2u] = mean; ${out}[g * 2u + 1u] = scale;`,
  ].join("\n");
  return { body, invocations: sizeOf(def.x.shape) / count };
};

const conv: RowKernel<"conv"> = (shader, def: ConvDef, extras) => {
  const [outputs, channels, kernelH, kernelW] = def.weightDims;
  const [, , height, width] = def.x.shape;
  const [, , outH, outW] = extras.shape;
  const [strideH, strideW] = def.strides;
  const [padTop, padLeft] = def.pads;
  const alongWidth = convRunsAlongWidth(def);
  const x = shader.hot(def.x, alongWidth ? 3 : 1);
  const [sn, sc, sh, sw] = x.strides;
  const tile = tileOf(shader, "conv", outputs);
  const weight = shader.data(
    alongWidth ? def.weight : channelsLastWeight(def.weight, def.weightDims),
    "S",
    (alongWidth ? kernelW : channels) % 4 === 0,
  );
  const aux = def.bias === null ? "" : shader.data(def.bias, "f32", false);
  const inner = alongWidth ? kernelW : channels;
  const innerStep = alongWidth ? sw : sc;
  const taps = alongWidth
    ? [
        `for (var c = 0u; c < ${channels}u; c++) { for (var ky = 0u; ky < ${kernelH}u; ky++) {`,
        `let xb = nb + c * ${sc}u + (y * ${strideH}u + ky) * ${sh}u + x * ${strideW * sw}u;`,
        `let wb = (c * ${kernelH}u + ky) * ${kernelW}u;`,
      ]
    : [
        `for (var ky = 0u; ky < ${kernelH}u; ky++) { for (var kx = 0u; kx < ${kernelW}u; kx++) {`,
        `let iy = i32(y * ${strideH}u + ky) - ${padTop};`,
        `let ix = i32(x * ${strideW}u + kx) - ${padLeft};`,
        `if (iy < 0 || ix < 0 || iy >= ${height} || ix >= ${width}) { continue; }`,
        `let xb = nb + u32(iy) * ${sh}u + u32(ix) * ${sw}u;`,
        `let wb = (ky * ${kernelW}u + kx) * ${channels}u;`,
      ];
  const body = [
    `let o = (g % ${outputs / tile}u) * ${tile}u;`,
    `let cell = g / ${outputs / tile}u;`,
    `let x = cell % ${outW}u;`,
    `let y = (cell / ${outW}u) % ${outH}u;`,
    `let n = cell / ${outH * outW}u;`,
    `let nb = ${x.offset}u + n * ${sn}u;`,
    accumulators(tile),
    ...taps,
    dotLoop(
      shader,
      "conv",
      inner,
      tile,
      (lane, k, four) => {
        const index = `(o + ${lane}u) * ${channels * kernelH * kernelW}u + wb + ${k}`;
        return four
          ? shader.load4(weight, index, 1)
          : shader.load1(weight, index);
      },
      (k, four) =>
        four
          ? shader.load4(x, `xb + ${k} * ${innerStep}u`, innerStep)
          : shader.load1(x, `xb + ${k} * ${innerStep}u`),
    ),
    "} }",
    ...range(tile).map(
      (lane) =>
        `emit(((n * ${outputs}u + o + ${lane}u) * ${outH}u + y) * ${outW}u + x, a${lane}${aux === "" ? "" : ` + ${aux}[o + ${lane}u]`});`,
    ),
  ].join("\n");
  return {
    body,
    invocations: extras.shape[0] * outH * outW * (outputs / tile),
  };
};

/**
 * Rank every element by counting the ones that beat it, ties going to the
 * lower index as onnxruntime does, and write the winners straight to their
 * sorted slot. No sort, no readback.
 */
const topK: RowKernel<"topK"> = (shader, def, extras) => {
  const last = def.x.shape.length - 1;
  const count = def.x.shape[last];
  const x = shader.hot(def.x, last, false);
  const valuesOut = extras.bindOut(extras.out);
  const indicesOut = extras.bindOut(def.indices);
  const at = (j: string): string =>
    shader.load1(x, `xb + ${j} * ${x.strides[last]}u`);
  const body = [
    `let row = g / ${count}u;`,
    `let i = g % ${count}u;`,
    `let xb = ${shader.base(def.x.shape.slice(0, last), x.strides.slice(0, last), x.offset, "row")};`,
    `let mine = ${at("i")};`,
    "var rank = 0u;",
    `for (var j = 0u; j < ${count}u; j++) {`,
    `let other = ${at("j")};`,
    "if (other > mine || (other == mine && j < i)) { rank++; }",
    "}",
    `if (rank < ${def.k}u) {`,
    `${valuesOut}[row * ${def.k}u + rank] = ${extras.typeOf(extras.out)}(mine);`,
    `${indicesOut}[row * ${def.k}u + rank] = i32(i);`,
    "}",
  ].join("\n");
  return { body, invocations: sizeOf(def.x.shape) };
};

export const ROW_KERNELS: { [K in RowDef["kind"]]: RowKernel<K> } = {
  linear,
  conv,
  matmul,
  softmax,
  softmaxMatmul,
  attention,
  layerNorm,
  normStats,
  topK,
};
