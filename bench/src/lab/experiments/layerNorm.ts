import { LAYER_NORM_EPSILON } from "../consts";
import { createComputeStep } from "../device";
import { createRng, isHalf, randomArray, sampleIndices } from "../numeric";
import type {
  Binding,
  ComputeStep,
  Env,
  Pool,
  Precision,
  Tensor,
  VariantDef,
} from "../types";
import {
  elementwiseNorm,
  ORT_NORM_WORKGROUP,
  ortNorm,
  rowLoopNorm,
  rowStats,
  type NormDims,
} from "../wgsl/layerNorm";
import type { LinearDims } from "../wgsl/linear";
import {
  createOrtStep,
  createTileStep,
  linearTensors,
  packWeights,
} from "./linear";
import { bestPrecision, checkBuffer, stepsBench, type Plan } from "./shared";

const VEC4 = "array<vec4<st>>";
const STATS = "array<vec2<f32>>";
const STATS_WORKGROUP = 8;

const storage = (
  name: string,
  type: string,
  buffer: GPUBuffer,
  writable = false,
): Binding => ({ kind: "storage", name, type, buffer, writable });

/** Rows with their own offset and spread, so a wrong mean or variance cannot cancel out. */
const normInput = (dims: NormDims): Float32Array => {
  const out = randomArray(
    `norm:x:${dims.rows}x${dims.width}`,
    dims.rows * dims.width,
    1,
  );
  const rng = createRng(dims.rows * 31 + dims.width);
  for (let row = 0; row < dims.rows; row++) {
    const offset = rng() - 0.5;
    const spread = 0.5 + rng() * 1.5;
    for (let i = 0; i < dims.width; i++) {
      const index = row * dims.width + i;
      out[index] = (out[index] ?? 0) * spread + offset;
    }
  }
  return out;
};

type NormTensors = { x: Tensor; gamma: Tensor; beta: Tensor };

export const normTensors = (
  pool: Pool,
  dims: NormDims,
  precision: Precision,
): NormTensors => {
  const key = `norm:${dims.rows}x${dims.width}`;
  return {
    x: pool.tensor(`${key}:x`, precision, () => normInput(dims)),
    gamma: pool.tensor(`${key}:gamma`, precision, () =>
      randomArray(`${key}:gamma`, dims.width, 0.5, 1),
    ),
    beta: pool.tensor(`${key}:beta`, precision, () =>
      randomArray(`${key}:beta`, dims.width, 0.5),
    ),
  };
};

/** Float64 LayerNorm of one row of `width` values starting at `start`. */
export const normalizeRow = (
  values: ArrayLike<number>,
  start: number,
  width: number,
  gamma: ArrayLike<number>,
  beta: ArrayLike<number>,
): Float64Array => {
  let sum = 0;
  for (let i = 0; i < width; i++) sum += values[start + i] ?? 0;
  const mean = sum / width;
  let squares = 0;
  for (let i = 0; i < width; i++) {
    squares += ((values[start + i] ?? 0) - mean) ** 2;
  }
  const invStd = 1 / Math.sqrt(squares / width + LAYER_NORM_EPSILON);
  const out = new Float64Array(width);
  for (let i = 0; i < width; i++) {
    out[i] =
      ((values[start + i] ?? 0) - mean) * invStd * (gamma[i] ?? 0) +
      (beta[i] ?? 0);
  }
  return out;
};

const normalizedRows = (
  pool: Pool,
  dims: NormDims,
  precision: Precision,
): Float64Array =>
  pool.memo(`norm:rows:${dims.rows}x${dims.width}:${isHalf(precision)}`, () => {
    const { x, gamma, beta } = normTensors(pool, dims, precision);
    const out = new Float64Array(dims.rows * dims.width);
    for (let row = 0; row < dims.rows; row++) {
      out.set(
        normalizeRow(
          x.values,
          row * dims.width,
          dims.width,
          gamma.values,
          beta.values,
        ),
        row * dims.width,
      );
    }
    return out;
  });

export const createStatsStep = (
  env: Env,
  dims: NormDims,
  precision: Precision,
  x: GPUBuffer,
  stats: GPUBuffer,
): Promise<ComputeStep> =>
  createComputeStep(env, {
    label: "layernorm/stats",
    precision,
    bindings: [storage("x", VEC4, x), storage("stats", STATS, stats, true)],
    body: rowStats(dims, STATS_WORKGROUP),
    dispatch: [Math.ceil(dims.rows / STATS_WORKGROUP), 1, 1],
  });

const createElementwiseStep = (
  env: Env,
  dims: NormDims,
  precision: Precision,
  tensors: NormTensors,
  stats: GPUBuffer,
  y: GPUBuffer,
): Promise<ComputeStep> =>
  createComputeStep(env, {
    label: "layernorm/elementwise",
    precision,
    bindings: [
      storage("x", VEC4, tensors.x.buffer),
      storage("stats", STATS, stats),
      storage("gamma", VEC4, tensors.gamma.buffer),
      storage("beta", VEC4, tensors.beta.buffer),
      storage("y", VEC4, y, true),
    ],
    body: elementwiseNorm(dims),
    dispatch: [Math.ceil(dims.width / 4 / 8), Math.ceil(dims.rows / 8), 1],
  });

const createOrtNormStep = (
  env: Env,
  dims: NormDims,
  precision: Precision,
  tensors: NormTensors,
  y: GPUBuffer,
): Promise<ComputeStep> =>
  createComputeStep(env, {
    label: "layernorm/ort",
    precision,
    bindings: [
      storage("x", VEC4, tensors.x.buffer),
      storage("gamma", VEC4, tensors.gamma.buffer),
      storage("beta", VEC4, tensors.beta.buffer),
      storage("y", VEC4, y, true),
    ],
    body: ortNorm(dims),
    dispatch: [dims.rows, 1, 1],
  });

/** Scratch for (mean, 1/std) per row; always f32, two per row. */
export const statsBuffer = (pool: Pool, key: string, rows: number): GPUBuffer =>
  pool.scratch(`stats:${key}`, rows * 2, "f32");

type NormKind = "row-loop" | "stats-only" | "stats-elementwise" | "ort";

const NORM_TEXT: Record<NormKind, string> = {
  "row-loop": "one invocation per row looping twice over it",
  "stats-only":
    "only the per-row mean and inverse deviation, which is all the folded form needs",
  "stats-elementwise":
    "a per-row statistics pass then one invocation per output vec4",
  ort: "onnxruntime 1.31.1's workgroup-memory reduction with seven barriers per row",
};

const normVariant = (
  dims: NormDims,
  kind: NormKind,
  precision: Precision,
  workgroup: number,
  quick: boolean,
): VariantDef => {
  const group = `layernorm-${dims.rows}x${dims.width}`;
  return {
    id: `${group}/${kind}/${precision}/wg${workgroup}x1`,
    group,
    description: `LayerNorm over the last axis of [${dims.rows}, ${dims.width}]: ${NORM_TEXT[kind]}.`,
    params: { kind, precision, workgroupX: workgroup, ...dims },
    quick,
    build: async (env) => {
      const { pool } = env;
      const tensors = normTensors(pool, dims, precision);
      const count = dims.rows * dims.width;
      const y = pool.scratch("norm:y", count, precision);
      const stats = statsBuffer(pool, "norm", dims.rows);
      const expectedRows = normalizedRows(pool, dims, precision);
      const indices = sampleIndices(count);
      const checkOutput = () =>
        checkBuffer(
          env,
          y,
          precision,
          indices,
          indices.map((i) => expectedRows[i] ?? NaN),
        );

      if (kind === "stats-only") {
        const step = await createStatsStep(
          env,
          dims,
          precision,
          tensors.x.buffer,
          stats,
        );
        const rows = sampleIndices(dims.rows);
        const expected = rows.flatMap((row) => {
          let sum = 0;
          let squares = 0;
          for (let i = 0; i < dims.width; i++) {
            const value = tensors.x.values[row * dims.width + i] ?? 0;
            sum += value;
            squares += value * value;
          }
          const mean = sum / dims.width;
          return [
            mean,
            1 /
              Math.sqrt(
                squares / dims.width - mean * mean + LAYER_NORM_EPSILON,
              ),
          ];
        });
        return stepsBench(env, {
          steps: [step],
          check: () =>
            checkBuffer(
              env,
              stats,
              "f32",
              rows.flatMap((row) => [row * 2, row * 2 + 1]),
              expected,
            ),
        });
      }
      if (kind === "stats-elementwise") {
        return stepsBench(env, {
          steps: [
            await createStatsStep(
              env,
              dims,
              precision,
              tensors.x.buffer,
              stats,
            ),
            await createElementwiseStep(
              env,
              dims,
              precision,
              tensors,
              stats,
              y,
            ),
          ],
          check: checkOutput,
          params: { dispatches: 2 },
        });
      }
      if (kind === "ort") {
        return stepsBench(env, {
          steps: [await createOrtNormStep(env, dims, precision, tensors, y)],
          check: checkOutput,
        });
      }
      const step = await createComputeStep(env, {
        label: "layernorm/row-loop",
        precision,
        bindings: [
          storage("x", VEC4, tensors.x.buffer),
          storage("gamma", VEC4, tensors.gamma.buffer),
          storage("beta", VEC4, tensors.beta.buffer),
          storage("y", VEC4, y, true),
        ],
        body: rowLoopNorm(dims, workgroup),
        dispatch: [Math.ceil(dims.rows / workgroup), 1, 1],
      });
      return stepsBench(env, { steps: [step], check: checkOutput });
    },
  };
};

/**
 * LayerNorm absorbed into the linear that follows it. With mean m and inverse
 * deviation s per row, LN(x) W + b = s (x W') - s m c + b', where W' = diag(gamma) W,
 * c holds the column sums of W' and b' = beta W + b. All three are computed
 * once on the CPU, so normalizing costs a statistics pass and nothing else.
 */
export const foldNorm = (
  rowMajor: ArrayLike<number>,
  bias: ArrayLike<number>,
  gamma: ArrayLike<number>,
  beta: ArrayLike<number>,
  inner: number,
  cols: number,
): { packed: Float32Array; colSums: Float32Array; bias: Float32Array } => {
  const scaled = new Float32Array(inner * cols);
  const colSums = new Float64Array(cols);
  const folded = Float64Array.from({ length: cols }, (_, m) => bias[m] ?? 0);
  for (let k = 0; k < inner; k++) {
    for (let m = 0; m < cols; m++) {
      const weight = rowMajor[k * cols + m] ?? 0;
      const value = weight * (gamma[k] ?? 0);
      scaled[k * cols + m] = value;
      colSums[m] = (colSums[m] ?? 0) + value;
      folded[m] = (folded[m] ?? 0) + weight * (beta[k] ?? 0);
    }
  }
  return {
    packed: packWeights(scaled, inner, cols),
    colSums: Float32Array.from(colSums),
    bias: Float32Array.from(folded),
  };
};

type NormLinearKind = "separate" | "folded" | "ort";

const NORM_LINEAR_TEXT: Record<NormLinearKind, string> = {
  separate:
    "statistics, elementwise normalize, then the tiled linear (three dispatches)",
  folded:
    "statistics, then a tiled linear with the normalization folded into its weights and epilogue (two dispatches)",
  ort: "the runtime's LayerNormalization then its packed Gemm (two dispatches, both with barriers)",
};

const normLinearVariant = (
  dims: LinearDims,
  kind: NormLinearKind,
  precision: Precision,
  quick: boolean,
): VariantDef => {
  const group = `layernorm-linear-${dims.inner}x${dims.cols}`;
  const norm: NormDims = { rows: dims.rows, width: dims.inner };
  return {
    id: `${group}/${kind}/${precision}`,
    group,
    description: `LayerNorm then linear ${dims.inner} to ${dims.cols}: ${NORM_LINEAR_TEXT[kind]}.`,
    params: { kind, precision, ...dims },
    quick,
    build: async (env) => {
      const { pool } = env;
      const tensors = normTensors(pool, norm, precision);
      const linear = linearTensors(
        pool,
        dims,
        precision,
        kind === "ort" ? "rowMajor" : "packed",
      );
      const stats = statsBuffer(pool, "norm-linear", dims.rows);
      const normalized = pool.scratch(
        "norm-linear:n",
        dims.rows * dims.inner,
        precision,
      );
      const y = pool.scratch("norm-linear:y", dims.rows * dims.cols, precision);
      const base = { dims, precision, y };

      let steps: ComputeStep[];
      if (kind === "ort") {
        steps = [
          await createOrtNormStep(env, norm, precision, tensors, normalized),
          await createOrtStep(env, {
            ...base,
            label: group,
            x: normalized,
            w: linear.w.buffer,
            b: linear.b.buffer,
          }),
        ];
      } else if (kind === "separate") {
        steps = [
          await createStatsStep(env, norm, precision, tensors.x.buffer, stats),
          await createElementwiseStep(
            env,
            norm,
            precision,
            tensors,
            stats,
            normalized,
          ),
          await createTileStep(env, {
            ...base,
            label: group,
            x: normalized,
            w: linear.w.buffer,
            b: linear.b.buffer,
          }),
        ];
      } else {
        // Folded from the unrounded parameters: an engine would fold before converting to f16.
        const raw = linearTensors(pool, dims, "f32", "rowMajor");
        const rawNorm = normTensors(pool, norm, "f32");
        const key = `folded:${dims.inner}x${dims.cols}`;
        const folded = pool.memo(key, () =>
          foldNorm(
            raw.rowMajor.values,
            raw.b.values,
            rawNorm.gamma.values,
            rawNorm.beta.values,
            dims.inner,
            dims.cols,
          ),
        );
        steps = [
          await createStatsStep(env, norm, precision, tensors.x.buffer, stats),
          await createTileStep(env, {
            ...base,
            label: group,
            x: tensors.x.buffer,
            w: pool.tensor(`${key}:w`, precision, () => folded.packed).buffer,
            b: pool.tensor(`${key}:b`, precision, () => folded.bias).buffer,
            fold: {
              stats,
              colSums: pool.tensor(`${key}:c`, precision, () => folded.colSums)
                .buffer,
            },
          }),
        ];
      }

      // The reference is always LayerNorm followed by the linear, with the unfolded weights.
      const reference = pool.memo(
        `norm-linear:reference:${isHalf(precision)}`,
        () => {
          const rows = normalizedRows(pool, norm, precision);
          const { rowMajor, b } = linearTensors(
            pool,
            dims,
            precision,
            "rowMajor",
          );
          const indices = sampleIndices(dims.rows * dims.cols);
          const expected = indices.map((index) => {
            const row = Math.floor(index / dims.cols);
            const col = index % dims.cols;
            let sum = b.values[col] ?? 0;
            for (let k = 0; k < dims.inner; k++) {
              sum +=
                (rows[row * dims.inner + k] ?? 0) *
                (rowMajor.values[k * dims.cols + col] ?? 0);
            }
            return sum;
          });
          return { indices, expected };
        },
      );
      return stepsBench(env, {
        steps,
        check: () =>
          checkBuffer(env, y, precision, reference.indices, reference.expected),
        macs: dims.rows * dims.inner * dims.cols,
        params: { dispatches: steps.length },
      });
    },
  };
};

export const layerNormVariants = (plan: Plan): VariantDef[] => {
  const { tokens: rows, width } = plan.shapes;
  const dims: NormDims = { rows, width };
  const best = bestPrecision(plan);
  // The runtime normalizes in f32 over f16 storage, which is what f16-store means here.
  const out: VariantDef[] = [
    normVariant(dims, "row-loop", best, 8, true),
    normVariant(dims, "row-loop", best, 1, false),
    normVariant(dims, "row-loop", best, 64, false),
    normVariant(dims, "stats-only", best, STATS_WORKGROUP, true),
    normVariant(dims, "stats-elementwise", best, STATS_WORKGROUP, true),
    normVariant(dims, "ort", best, ORT_NORM_WORKGROUP, true),
  ];
  if (best !== "f32") {
    out.push(
      normVariant(dims, "row-loop", "f32", 8, false),
      normVariant(dims, "stats-elementwise", "f32", STATS_WORKGROUP, false),
      normVariant(dims, "ort", "f32", ORT_NORM_WORKGROUP, false),
    );
  }
  const linear: LinearDims = { rows, inner: width, cols: width };
  const shipping: Precision = plan.shaderF16 ? "f16" : "f32";
  out.push(
    normLinearVariant(linear, "separate", best, true),
    normLinearVariant(linear, "folded", best, true),
    normLinearVariant(linear, "ort", shipping, true),
  );
  if (plan.shaderF16) {
    out.push(
      normLinearVariant(linear, "folded", "f16", true),
      normLinearVariant(linear, "folded", "f32", false),
      normLinearVariant(linear, "separate", "f32", false),
    );
  }
  return out;
};
