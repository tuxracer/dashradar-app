import {
  BLOCK_COUNT,
  CHAIN_TOLERANCE_FACTOR,
  DEFAULT_GLOBAL_BLOCKS,
  TOLERANCE,
  VERIFY_CHAIN_TOKENS,
} from "../consts";
import { readBuffer, readRanges } from "../device";
import {
  bytesPerElement,
  compare,
  decodeBytes,
  gelu,
  randomArray,
  spreadIndices,
} from "../numeric";
import type {
  ComputeStep,
  Env,
  Pool,
  Precision,
  Shapes,
  Verdict,
  VariantDef,
} from "../types";
import type { AttentionDims } from "../wgsl/attention";
import type { LinearDims } from "../wgsl/linear";
import {
  attendRow,
  attentionMacs,
  createFusedSoftmaxSteps,
  probabilityCount,
} from "./attention";
import {
  createStatsStep,
  foldNorm,
  normalizeRow,
  statsBuffer,
} from "./layerNorm";
import { createTileStep, packWeights } from "./linear";
import { allPrecisions, bestPrecision, stepsBench, type Plan } from "./shared";

const GROUP = "block-chain";

type Affine = { w: Float32Array; b: Float32Array; inner: number; cols: number };
type Norm = { gamma: Float32Array; beta: Float32Array };

/** One block's parameters, unrounded. Every block of the chain reuses them. */
type BlockParams = {
  norm1: Norm;
  q: Affine;
  k: Affine;
  v: Affine;
  proj: Affine;
  scale1: Float32Array;
  norm2: Norm;
  fc1: Affine;
  fc2: Affine;
  scale2: Float32Array;
};

const affine = (name: string, inner: number, cols: number): Affine => ({
  w: randomArray(`chain:${name}:w`, inner * cols, Math.sqrt(3 / inner)),
  b: randomArray(`chain:${name}:b`, cols, 0.2),
  inner,
  cols,
});

const norm = (name: string, width: number): Norm => ({
  gamma: randomArray(`chain:${name}:gamma`, width, 0.3, 1),
  beta: randomArray(`chain:${name}:beta`, width, 0.3),
});

const blockParams = (pool: Pool, shapes: Shapes): BlockParams =>
  pool.memo("chain:params", () => {
    const { width, hidden } = shapes;
    return {
      norm1: norm("norm1", width),
      q: affine("q", width, width),
      k: affine("k", width, width),
      v: affine("v", width, width),
      proj: affine("proj", width, width),
      scale1: randomArray("chain:scale1", width, 0.25, 0.5),
      norm2: norm("norm2", width),
      fc1: affine("fc1", width, hidden),
      fc2: affine("fc2", hidden, width),
      scale2: randomArray("chain:scale2", width, 0.25, 0.5),
    };
  });

const windowedDims = (shapes: Shapes): AttentionDims => ({
  window: shapes.window,
  windows: shapes.windows,
  heads: shapes.heads,
  headDim: shapes.headDim,
});

const globalDims = (shapes: Shapes): AttentionDims => ({
  ...windowedDims(shapes),
  window: shapes.tokens,
  windows: 1,
});

type BlockHead = {
  stats: ComputeStep;
  q: ComputeStep;
  k: ComputeStep;
  v: ComputeStep;
  proj: ComputeStep;
};

type ChainSteps = {
  /** Steps that read the block input: the first block reads the pristine input, later ones the running state. */
  first: BlockHead;
  rest: BlockHead;
  windowed: ComputeStep[];
  global: ComputeStep[];
  tail: ComputeStep[];
  input: Float32Array;
  state: GPUBuffer;
};

/**
 * Ten dispatches per block: statistics, q, k and v with the first LayerNorm
 * folded in, fused scores and softmax, probabilities times values, projection
 * with the residual, statistics again, fc1 with the second LayerNorm and GELU
 * folded in, fc2 with the residual. Built once per precision and shared by
 * every chain variant.
 */
const chainSteps = (env: Env, precision: Precision): Promise<ChainSteps> =>
  env.pool.memo(`chain:steps:${precision}`, async () => {
    const { pool, shapes } = env;
    const { tokens: rows, width, hidden } = shapes;
    const params = blockParams(pool, shapes);
    const count = rows * width;
    const tensor = (name: string, make: () => Float32Array): GPUBuffer =>
      pool.tensor(`chain:${name}`, precision, make).buffer;
    const scratch = (name: string, size = count): GPUBuffer =>
      pool.scratch(`chain:${name}`, size, precision);

    const input = pool.tensor("chain:x0", precision, () =>
      randomArray("chain:x0", count, 1),
    );
    const state = scratch("x");
    const mid = scratch("x2");
    const q = scratch("q");
    const k = scratch("k");
    const v = scratch("v");
    const attended = scratch("a");
    const expanded = scratch("h", rows * hidden);
    const stats1 = statsBuffer(pool, "chain:1", rows);
    const stats2 = statsBuffer(pool, "chain:2", rows);

    const plain = (name: string, layer: Affine) => ({
      w: tensor(`${name}:w`, () =>
        packWeights(layer.w, layer.inner, layer.cols),
      ),
      b: tensor(`${name}:b`, () => layer.b),
    });
    const folded = (name: string, layer: Affine, by: Norm) => {
      const fold = pool.memo(`chain:fold:${name}`, () =>
        foldNorm(layer.w, layer.b, by.gamma, by.beta, layer.inner, layer.cols),
      );
      return {
        w: tensor(`${name}:w`, () => fold.packed),
        b: tensor(`${name}:b`, () => fold.bias),
        colSums: tensor(`${name}:c`, () => fold.colSums),
      };
    };
    const square: LinearDims = { rows, inner: width, cols: width };
    const projection = plain("proj", params.proj);
    const scale1 = tensor("scale1", () => params.scale1);

    const head = async (x: GPUBuffer): Promise<BlockHead> => {
      const project = async (name: "q" | "k" | "v", y: GPUBuffer) => {
        const layer = folded(name, params[name], params.norm1);
        return createTileStep(env, {
          label: `${GROUP}/${name}`,
          dims: square,
          precision,
          x,
          w: layer.w,
          b: layer.b,
          y,
          fold: { stats: stats1, colSums: layer.colSums },
        });
      };
      return {
        stats: await createStatsStep(
          env,
          { rows, width },
          precision,
          x,
          stats1,
        ),
        q: await project("q", q),
        k: await project("k", k),
        v: await project("v", v),
        proj: await createTileStep(env, {
          label: `${GROUP}/proj`,
          dims: square,
          precision,
          x: attended,
          w: projection.w,
          b: projection.b,
          y: mid,
          residual: { layerScale: scale1, input: x },
        }),
      };
    };
    const attention = (
      dims: AttentionDims,
      name: string,
    ): Promise<ComputeStep[]> =>
      createFusedSoftmaxSteps(env, dims, precision, {
        q,
        k,
        v,
        p: scratch(`p:${name}`, probabilityCount(dims)),
        y: attended,
      });

    const fc1 = folded("fc1", params.fc1, params.norm2);
    const fc2 = plain("fc2", params.fc2);
    const tail = [
      await createStatsStep(env, { rows, width }, precision, mid, stats2),
      await createTileStep(env, {
        label: `${GROUP}/fc1`,
        dims: { rows, inner: width, cols: hidden },
        precision,
        x: mid,
        w: fc1.w,
        b: fc1.b,
        y: expanded,
        fold: { stats: stats2, colSums: fc1.colSums },
        epilogue: "gelu",
      }),
      await createTileStep(env, {
        label: `${GROUP}/fc2`,
        dims: { rows, inner: hidden, cols: width },
        precision,
        x: expanded,
        w: fc2.w,
        b: fc2.b,
        y: state,
        residual: {
          layerScale: tensor("scale2", () => params.scale2),
          input: mid,
        },
      }),
    ];
    return {
      first: await head(input.buffer),
      rest: await head(state),
      windowed: await attention(windowedDims(shapes), "windowed"),
      global: await attention(globalDims(shapes), "global"),
      tail,
      input: input.values,
      state,
    };
  });

/** Which blocks attend globally: evenly spaced, which for 3 of 12 gives the shipping 3, 6 and 9. */
const globalBlockSet = (blocks: number, globalBlocks: number): Set<number> =>
  new Set(
    Array.from({ length: globalBlocks }, (_, i) =>
      Math.min(blocks - 1, Math.round(((i + 1) * blocks) / (globalBlocks + 1))),
    ),
  );

const assemble = (
  steps: ChainSteps,
  blocks: number,
  globalBlocks: number,
): ComputeStep[] => {
  const global =
    globalBlocks >= blocks ? null : globalBlockSet(blocks, globalBlocks);
  return Array.from({ length: blocks }, (_, block) => {
    const head = block === 0 ? steps.first : steps.rest;
    const attention =
      !global || global.has(block) ? steps.global : steps.windowed;
    return [
      head.stats,
      head.q,
      head.k,
      head.v,
      ...attention,
      head.proj,
      ...steps.tail,
    ];
  }).flat();
};

const apply = (layer: Affine, input: ArrayLike<number>): Float64Array => {
  const out = Float64Array.from(layer.b);
  for (let k = 0; k < layer.inner; k++) {
    const value = input[k] ?? 0;
    for (let m = 0; m < layer.cols; m++) {
      out[m] = (out[m] ?? 0) + value * (layer.w[k * layer.cols + m] ?? 0);
    }
  }
  return out;
};

/**
 * Float64 reference for one block at a few tokens, written as the unfused
 * operations (LayerNorm, linear, softmax, GELU, residual) with the unfolded,
 * unrounded parameters. Keys and values are needed for every token of each
 * window a checked token lives in, which is the bulk of the cost.
 */
const blockReference = (
  shapes: Shapes,
  params: BlockParams,
  input: Float32Array,
  dims: AttentionDims,
): { tokens: number[]; expected: Float64Array } => {
  const { width } = shapes;
  const { window, windows, heads, headDim } = dims;
  const checkedWindows = windows === 1 ? [0] : [0, windows - 1];
  const perWindow = Math.ceil(VERIFY_CHAIN_TOKENS / checkedWindows.length);
  const tokens = checkedWindows.flatMap((w) =>
    spreadIndices(window, perWindow).map((i) => w * window + i),
  );
  const keys = new Float64Array(window * windows * width);
  const values = new Float64Array(keys.length);
  const normalized = (token: number): Float64Array =>
    normalizeRow(
      input,
      token * width,
      width,
      params.norm1.gamma,
      params.norm1.beta,
    );
  for (const w of checkedWindows) {
    for (let token = w * window; token < (w + 1) * window; token++) {
      const row = normalized(token);
      keys.set(apply(params.k, row), token * width);
      values.set(apply(params.v, row), token * width);
    }
  }
  const expected = new Float64Array(tokens.length * width);
  tokens.forEach((token, slot) => {
    const query = apply(params.q, normalized(token));
    const attended = new Float64Array(width);
    for (let head = 0; head < heads; head++) {
      const row =
        (Math.floor(token / window) * heads + head) * window + (token % window);
      attended.set(
        attendRow(dims, row, query, 0, keys, values).output,
        head * headDim,
      );
    }
    const projected = apply(params.proj, attended);
    const mid = projected.map(
      (value, i) =>
        (input[token * width + i] ?? 0) + value * (params.scale1[i] ?? 0),
    );
    const hidden = apply(
      params.fc1,
      normalizeRow(mid, 0, width, params.norm2.gamma, params.norm2.beta),
    ).map(gelu);
    const reduced = apply(params.fc2, hidden);
    expected.set(
      mid.map(
        (value, i) => value + (reduced[i] ?? 0) * (params.scale2[i] ?? 0),
      ),
      slot * width,
    );
  });
  return { tokens, expected };
};

const chainVariant = (
  plan: Plan,
  blocks: number,
  globalBlocks: number,
  precision: Precision,
  quick: boolean,
): VariantDef => {
  const { shapes } = plan;
  const single = blocks === 1;
  const name = single
    ? `1-block-${globalBlocks === 1 ? "global" : "windowed"}`
    : `${blocks}-blocks-global-${globalBlocks}`;
  const linearMacs =
    shapes.tokens *
    (4 * shapes.width * shapes.width + 2 * shapes.width * shapes.hidden);
  const macs =
    blocks * linearMacs +
    globalBlocks * attentionMacs(globalDims(shapes)) +
    (blocks - globalBlocks) * attentionMacs(windowedDims(shapes));
  return {
    id: `${GROUP}/${name}/${precision}`,
    group: GROUP,
    description: single
      ? `One synthetic transformer block with ${globalBlocks === 1 ? "global" : "windowed"} attention in the fused formulation, ten dispatches, checked against an unfused CPU reference.`
      : `${blocks} synthetic transformer blocks, ${globalBlocks} with global attention, as ${blocks * 10} dispatches in one pass and one submit; the first estimate of a purpose-built engine's backbone time.`,
    params: {
      blocks,
      globalBlocks,
      precision,
      dispatches: blocks * 10,
      tokens: shapes.tokens,
      width: shapes.width,
      weights: "random, shared by every block",
    },
    quick,
    build: async (env) => {
      const steps = await chainSteps(env, precision);
      const sequence = assemble(steps, blocks, globalBlocks);
      const check = async (): Promise<Verdict> => {
        if (!single) {
          // No reference at this depth: the single-block variants cover the arithmetic.
          const output = await readBuffer(env, steps.state, precision);
          return { ok: output.every((value) => Number.isFinite(value)) };
        }
        const dims =
          globalBlocks === 1 ? globalDims(shapes) : windowedDims(shapes);
        const reference = blockReference(
          shapes,
          blockParams(env.pool, shapes),
          steps.input,
          dims,
        );
        const rowBytes = shapes.width * bytesPerElement(precision);
        const ranges = await readRanges(
          env,
          steps.state,
          reference.tokens.map((token) => ({
            offset: token * rowBytes,
            size: rowBytes,
          })),
        );
        return compare(
          ranges.flatMap((range) => [...decodeBytes(range, precision)]),
          reference.expected,
          TOLERANCE[precision] * CHAIN_TOLERANCE_FACTOR,
        );
      };
      return stepsBench(env, { steps: sequence, check, macs });
    },
  };
};

export const chainVariants = (plan: Plan): VariantDef[] => {
  const best = bestPrecision(plan);
  return allPrecisions(plan).flatMap((precision) => {
    const quick = precision === "f32" || precision === best;
    return [
      chainVariant(plan, 1, 0, precision, quick),
      chainVariant(plan, 1, 1, precision, quick),
      chainVariant(plan, BLOCK_COUNT, DEFAULT_GLOBAL_BLOCKS, precision, quick),
      chainVariant(plan, BLOCK_COUNT, BLOCK_COUNT, precision, quick),
    ];
  });
};
