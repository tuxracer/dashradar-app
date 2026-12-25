import { TOLERANCE, VERIFY_ATTENTION_ROWS } from "../consts";
import { createComputeStep, readRanges } from "../device";
import {
  bytesPerElement,
  compare,
  decodeBytes,
  isHalf,
  randomArray,
  spreadIndices,
} from "../numeric";
import type {
  Binding,
  ComputeStep,
  Env,
  Pool,
  Precision,
  Verdict,
  VariantDef,
} from "../types";
import {
  fusedAttentionPass,
  paddedWindow,
  scoresPass,
  scoresSoftmaxPass,
  softmaxPass,
  VALUE_PARTS,
  valuesPass,
  type AttentionDims,
} from "../wgsl/attention";
import { allPrecisions, bestPrecision, stepsBench, type Plan } from "./shared";

const VEC4 = "array<vec4<st>>";
const SCALAR = "array<st>";
const ROW_WORKGROUP = 8;
const FUSED_WORKGROUP = 4;
/** Queries are scaled up so the softmax is peaked, not a near-uniform average. */
const QUERY_AMPLITUDE = 4;

const storage = (
  name: string,
  type: string,
  buffer: GPUBuffer,
  writable = false,
): Binding => ({ kind: "storage", name, type, buffer, writable });

type AttentionBuffers = {
  q: GPUBuffer;
  k: GPUBuffer;
  v: GPUBuffer;
  /** Probabilities, [windows * heads * window][padded window]. */
  p: GPUBuffer;
  y: GPUBuffer;
};

const tokensOf = (dims: AttentionDims): number => dims.window * dims.windows;
const widthOf = (dims: AttentionDims): number => dims.heads * dims.headDim;
const rowsOf = (dims: AttentionDims): number =>
  dims.windows * dims.heads * dims.window;

export const attentionMacs = (dims: AttentionDims): number =>
  2 * rowsOf(dims) * dims.window * dims.headDim;

/** Scores and softmax in one pass, then probabilities times values: the two-dispatch form the chain uses. */
export const createFusedSoftmaxSteps = async (
  env: Env,
  dims: AttentionDims,
  precision: Precision,
  buffers: AttentionBuffers,
): Promise<ComputeStep[]> => [
  await createComputeStep(env, {
    label: "attention/scores-softmax",
    precision,
    bindings: [
      storage("q", VEC4, buffers.q),
      storage("k", VEC4, buffers.k),
      storage("p", VEC4, buffers.p, true),
    ],
    body: scoresSoftmaxPass(dims, ROW_WORKGROUP),
    dispatch: [
      Math.ceil(dims.window / ROW_WORKGROUP),
      dims.windows * dims.heads,
      1,
    ],
  }),
  await createValuesStep(env, dims, precision, buffers),
];

const createValuesStep = (
  env: Env,
  dims: AttentionDims,
  precision: Precision,
  buffers: AttentionBuffers,
): Promise<ComputeStep> =>
  createComputeStep(env, {
    label: "attention/values",
    precision,
    bindings: [
      storage("p", SCALAR, buffers.p),
      storage("v", VEC4, buffers.v),
      storage("y", VEC4, buffers.y, true),
    ],
    body: valuesPass(dims),
    dispatch: [
      Math.ceil((dims.heads * VALUE_PARTS) / 8),
      Math.ceil(tokensOf(dims) / 8),
      1,
    ],
  });

export const probabilityCount = (dims: AttentionDims): number =>
  rowsOf(dims) * paddedWindow(dims.window);

type RowReference = {
  /** Flat (window, head, query) row. */
  row: number;
  scores: Float64Array;
  probabilities: Float64Array;
  output: Float64Array;
};

/** Float64 attention for one (window, head, query token) row. */
export const attendRow = (
  dims: AttentionDims,
  row: number,
  query: ArrayLike<number>,
  queryStart: number,
  keys: ArrayLike<number>,
  values: ArrayLike<number>,
): RowReference => {
  const { window, heads, headDim } = dims;
  const width = widthOf(dims);
  const head = Math.floor(row / window) % heads;
  const firstToken = Math.floor(row / window / heads) * window;
  const lane = head * headDim;
  const scores = new Float64Array(window);
  let peak = -Infinity;
  for (let j = 0; j < window; j++) {
    let sum = 0;
    const keyStart = (firstToken + j) * width + lane;
    for (let d = 0; d < headDim; d++) {
      sum += (query[queryStart + lane + d] ?? 0) * (keys[keyStart + d] ?? 0);
    }
    scores[j] = sum / Math.sqrt(headDim);
    peak = Math.max(peak, scores[j] ?? 0);
  }
  const probabilities = scores.map((score) => Math.exp(score - peak));
  const total = probabilities.reduce((sum, value) => sum + value, 0);
  const output = new Float64Array(headDim);
  for (let j = 0; j < window; j++) {
    const weight = (probabilities[j] ?? 0) / total;
    probabilities[j] = weight;
    const valueStart = (firstToken + j) * width + lane;
    for (let d = 0; d < headDim; d++) {
      output[d] = (output[d] ?? 0) + weight * (values[valueStart + d] ?? 0);
    }
  }
  return { row, scores, probabilities, output };
};

const attentionTensors = (
  pool: Pool,
  dims: AttentionDims,
  precision: Precision,
) => {
  const count = tokensOf(dims) * widthOf(dims);
  const key = `attention:${dims.windows}x${dims.window}`;
  return {
    q: pool.tensor(`${key}:q`, precision, () =>
      randomArray(`${key}:q`, count, QUERY_AMPLITUDE),
    ),
    k: pool.tensor(`${key}:k`, precision, () =>
      randomArray(`${key}:k`, count, 1),
    ),
    v: pool.tensor(`${key}:v`, precision, () =>
      randomArray(`${key}:v`, count, 1),
    ),
  };
};

type AttentionKind =
  | "three-pass"
  | "fused-softmax"
  | "fused-all"
  | "pass-scores"
  | "pass-softmax"
  | "pass-values"
  | "pass-scores-softmax";

const KIND_TEXT: Record<AttentionKind, string> = {
  "three-pass":
    "a scores pass, a softmax pass, then probabilities times values",
  "fused-softmax":
    "scores and softmax fused into one pass writing probabilities, then probabilities times values",
  "fused-all":
    "one pass that never writes the probability matrix, computing each score twice",
  "pass-scores": "the scores pass on its own",
  "pass-softmax": "the softmax pass on its own",
  "pass-values": "the probabilities-times-values pass on its own",
  "pass-scores-softmax": "the fused scores-and-softmax pass on its own",
};

const attentionVariant = (
  dims: AttentionDims,
  kind: AttentionKind,
  precision: Precision,
  quick: boolean,
): VariantDef => {
  const global = dims.windows === 1;
  const group = global
    ? `attention-global-${dims.window}`
    : `attention-window-${dims.windows}x${dims.window}`;
  const width = widthOf(dims);
  const padded = paddedWindow(dims.window);
  return {
    id: `${group}/${kind}/${precision}`,
    group,
    description: `Attention for ${dims.heads} heads of ${dims.headDim} over ${global ? `${dims.window} global tokens` : `${dims.windows} windows of ${dims.window} tokens`}: ${KIND_TEXT[kind]}.`,
    params: { kind, precision, ...dims },
    quick,
    build: async (env) => {
      const { pool } = env;
      const tensors = attentionTensors(pool, dims, precision);
      const buffers: AttentionBuffers = {
        q: tensors.q.buffer,
        k: tensors.k.buffer,
        v: tensors.v.buffer,
        p: pool.scratch("attention:p", probabilityCount(dims), precision),
        y: pool.scratch("attention:y", tokensOf(dims) * width, precision),
      };
      const s = pool.scratch("attention:s", probabilityCount(dims), precision);

      const scores = (): Promise<ComputeStep> =>
        createComputeStep(env, {
          label: "attention/scores",
          precision,
          bindings: [
            storage("q", VEC4, buffers.q),
            storage("k", VEC4, buffers.k),
            storage("s", VEC4, s, true),
          ],
          body: scoresPass(dims),
          dispatch: [
            Math.ceil(padded / 4 / 8),
            Math.ceil(dims.window / 8),
            dims.windows * dims.heads,
          ],
        });
      const softmax = (): Promise<ComputeStep> =>
        createComputeStep(env, {
          label: "attention/softmax",
          precision,
          bindings: [
            storage("s", VEC4, s),
            storage("p", VEC4, buffers.p, true),
          ],
          body: softmaxPass(dims),
          dispatch: [Math.ceil(rowsOf(dims) / 16), 1, 1],
        });
      const fusedAll = (): Promise<ComputeStep> =>
        createComputeStep(env, {
          label: "attention/fused-all",
          precision,
          bindings: [
            storage("q", VEC4, buffers.q),
            storage("k", VEC4, buffers.k),
            storage("v", VEC4, buffers.v),
            storage("y", VEC4, buffers.y, true),
          ],
          body: fusedAttentionPass(dims, FUSED_WORKGROUP),
          dispatch: [
            Math.ceil(dims.window / FUSED_WORKGROUP),
            dims.windows * dims.heads,
            1,
          ],
        });

      const references = pool.memo(
        `attention:reference:${dims.windows}x${dims.window}:${isHalf(precision)}`,
        () =>
          spreadIndices(rowsOf(dims), VERIFY_ATTENTION_ROWS).map((row) => {
            const token =
              Math.floor(row / dims.window / dims.heads) * dims.window +
              (row % dims.window);
            return attendRow(
              dims,
              row,
              tensors.q.values,
              token * width,
              tensors.k.values,
              tensors.v.values,
            );
          }),
      );
      const bytes = bytesPerElement(precision);
      const checkRows = async (
        buffer: GPUBuffer,
        pick: (reference: RowReference) => Float64Array,
      ): Promise<Verdict> => {
        const ranges = await readRanges(
          env,
          buffer,
          references.map(({ row }) => ({
            offset: row * padded * bytes,
            size: padded * bytes,
          })),
        );
        const actual = ranges.flatMap((range) => [
          ...decodeBytes(range, precision).subarray(0, dims.window),
        ]);
        return compare(
          actual,
          references.flatMap((r) => [...pick(r)]),
          TOLERANCE[precision],
        );
      };
      const checkOutput = async (): Promise<Verdict> => {
        const ranges = await readRanges(
          env,
          buffers.y,
          references.map(({ row }) => {
            const head = Math.floor(row / dims.window) % dims.heads;
            const token =
              Math.floor(row / dims.window / dims.heads) * dims.window +
              (row % dims.window);
            return {
              offset: (token * width + head * dims.headDim) * bytes,
              size: dims.headDim * bytes,
            };
          }),
        );
        const actual = ranges.flatMap((range) => [
          ...decodeBytes(range, precision).subarray(0, dims.headDim),
        ]);
        return compare(
          actual,
          references.flatMap((r) => [...r.output]),
          TOLERANCE[precision],
        );
      };

      const half = attentionMacs(dims) / 2;
      switch (kind) {
        case "three-pass":
          return stepsBench(env, {
            steps: [
              await scores(),
              await softmax(),
              await createValuesStep(env, dims, precision, buffers),
            ],
            check: checkOutput,
            macs: half * 2,
            params: { dispatches: 3 },
          });
        case "fused-softmax":
          return stepsBench(env, {
            steps: await createFusedSoftmaxSteps(env, dims, precision, buffers),
            check: checkOutput,
            macs: half * 2,
            params: { dispatches: 2 },
          });
        case "fused-all":
          // Counted as the useful work, so the rate is comparable with the other forms.
          return stepsBench(env, {
            steps: [await fusedAll()],
            check: checkOutput,
            macs: half * 2,
            params: { dispatches: 1 },
          });
        case "pass-scores":
          return stepsBench(env, {
            steps: [await scores()],
            check: () => checkRows(s, (r) => r.scores),
            macs: half,
          });
        case "pass-softmax":
          return stepsBench(env, {
            prepare: [await scores()],
            steps: [await softmax()],
            check: () => checkRows(buffers.p, (r) => r.probabilities),
          });
        case "pass-values":
          return stepsBench(env, {
            prepare: [await scores(), await softmax()],
            steps: [await createValuesStep(env, dims, precision, buffers)],
            check: checkOutput,
            macs: half,
          });
        case "pass-scores-softmax": {
          const [first] = await createFusedSoftmaxSteps(
            env,
            dims,
            precision,
            buffers,
          );
          return stepsBench(env, {
            steps: first ? [first] : [],
            check: () => checkRows(buffers.p, (r) => r.probabilities),
            macs: half,
          });
        }
      }
    },
  };
};

const COMPOSITES: AttentionKind[] = [
  "three-pass",
  "fused-softmax",
  "fused-all",
];
const PASSES: AttentionKind[] = [
  "pass-scores",
  "pass-softmax",
  "pass-values",
  "pass-scores-softmax",
];

export const attentionVariants = (plan: Plan): VariantDef[] => {
  const { window, windows, tokens, heads, headDim } = plan.shapes;
  const best = bestPrecision(plan);
  const shapes: AttentionDims[] = [
    { window, windows, heads, headDim },
    { window: tokens, windows: 1, heads, headDim },
  ];
  return shapes.flatMap((dims) => [
    ...[...COMPOSITES, ...PASSES].map((kind) =>
      attentionVariant(dims, kind, best, true),
    ),
    ...allPrecisions(plan)
      .filter((precision) => precision !== best)
      .flatMap((precision) =>
        COMPOSITES.map((kind) =>
          attentionVariant(dims, kind, precision, false),
        ),
      ),
  ]);
};
