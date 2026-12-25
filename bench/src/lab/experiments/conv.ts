import { createComputeStep } from "../device";
import { isHalf, randomArray, sampleIndices } from "../numeric";
import type { Binding, Precision, VariantDef } from "../types";
import { directConv, packedConv, type ConvDims } from "../wgsl/conv";
import type { LinearDims } from "../wgsl/linear";
import {
  createOrtStep,
  createTileStep,
  linearReference,
  linearTensors,
} from "./linear";
import { bestPrecision, checkBuffer, stepsBench, type Plan } from "./shared";

const TAPS = 9;

const storage = (
  name: string,
  type: string,
  buffer: GPUBuffer,
  writable = false,
): Binding => ({ kind: "storage", name, type, buffer, writable });

/** [Cout/4][tap][Cin][4]: the packed kernel's inner loop reads consecutive vec4s. */
const packConvWeights = (
  direct: Float32Array,
  channels: number,
): Float32Array => {
  const out = new Float32Array(direct.length);
  for (let co = 0; co < channels; co++) {
    for (let tap = 0; tap < TAPS; tap++) {
      for (let ci = 0; ci < channels; ci++) {
        out[(((co >> 2) * TAPS + tap) * channels + ci) * 4 + (co & 3)] =
          direct[(co * TAPS + tap) * channels + ci] ?? 0;
      }
    }
  }
  return out;
};

const convVariant = (
  dims: ConvDims,
  packed: boolean,
  precision: Precision,
): VariantDef => {
  const { map, channels } = dims;
  const group = `conv3x3-${channels}x${channels}-${map}x${map}`;
  const key = `conv:${channels}:${map}`;
  return {
    id: `${group}/${packed ? "vec4-packed" : "direct"}/${precision}/wg8x8`,
    group,
    description: packed
      ? `3x3 convolution ${channels} to ${channels} on a ${map}x${map} map, one invocation per vec4 of output channels.`
      : `3x3 convolution ${channels} to ${channels} on a ${map}x${map} map, one invocation per output element with scalar loads.`,
    params: { kernel: packed ? "vec4-packed" : "direct", precision, ...dims },
    quick: true,
    build: async (env) => {
      const { pool } = env;
      const count = map * map * channels;
      const directWeights = (): Float32Array =>
        pool.memo(`${key}:w:raw`, () =>
          randomArray(
            `${key}:w`,
            channels * TAPS * channels,
            Math.sqrt(3 / (TAPS * channels)),
          ),
        );
      const x = pool.tensor(`${key}:x`, precision, () =>
        randomArray(`${key}:x`, count, 1),
      );
      const direct = pool.tensor(`${key}:w:direct`, precision, directWeights);
      const b = pool.tensor(`${key}:b`, precision, () =>
        randomArray(`${key}:b`, channels, 0.5),
      );
      const w = packed
        ? pool.tensor(`${key}:w:packed`, precision, () =>
            packConvWeights(directWeights(), channels),
          )
        : direct;
      const y = pool.scratch(`${key}:y`, count, precision);
      const type = packed ? "array<vec4<st>>" : "array<st>";
      const step = await createComputeStep(env, {
        label: group,
        precision,
        bindings: [
          storage("x", type, x.buffer),
          storage("w", type, w.buffer),
          storage("b", type, b.buffer),
          storage("y", type, y, true),
        ],
        body: packed ? packedConv(dims) : directConv(dims),
        dispatch: [
          Math.ceil(channels / (packed ? 4 : 1) / 8),
          Math.ceil(map / 8),
          map,
        ],
      });
      const reference = pool.memo(
        `${key}:reference:${isHalf(precision)}`,
        () => {
          const indices = sampleIndices(count);
          const expected = indices.map((index) => {
            const co = index % channels;
            const px = Math.floor(index / channels) % map;
            const py = Math.floor(index / channels / map);
            let sum = b.values[co] ?? 0;
            for (let ky = 0; ky < 3; ky++) {
              for (let kx = 0; kx < 3; kx++) {
                const iy = py + ky - 1;
                const ix = px + kx - 1;
                if (iy < 0 || iy >= map || ix < 0 || ix >= map) continue;
                const xBase = (iy * map + ix) * channels;
                const wBase = ((co * 3 + ky) * 3 + kx) * channels;
                for (let ci = 0; ci < channels; ci++) {
                  sum +=
                    (x.values[xBase + ci] ?? 0) *
                    (direct.values[wBase + ci] ?? 0);
                }
              }
            }
            return sum;
          });
          return { indices, expected };
        },
      );
      // Taps that fall off the map are skipped, so the count is a little under 9 per output.
      const validTaps = (3 * map - 2) ** 2;
      return stepsBench(env, {
        steps: [step],
        check: () =>
          checkBuffer(env, y, precision, reference.indices, reference.expected),
        macs: validTaps * channels * channels,
      });
    },
  };
};

/** A 1x1 convolution is a linear over the pixels, so it reuses the linear kernels. */
const pointwiseVariant = (
  dims: LinearDims,
  ort: boolean,
  precision: Precision,
  quick: boolean,
): VariantDef => {
  const group = `conv1x1-${dims.inner}x${dims.cols}`;
  return {
    id: `${group}/${ort ? "ort" : "tile4x4"}/${precision}/wg8x8`,
    group,
    description: `1x1 convolution ${dims.inner} to ${dims.cols} over ${dims.rows} pixels as a linear, ${ort ? "with the runtime's packed structure" : "with the barrier-free 4 by 4 tile"}.`,
    params: { kernel: ort ? "ort" : "tile4x4", precision, ...dims },
    quick,
    build: async (env) => {
      const { pool } = env;
      const { x, w, b } = linearTensors(
        pool,
        dims,
        precision,
        ort ? "rowMajor" : "packed",
      );
      const y = pool.scratch(`${group}:y`, dims.rows * dims.cols, precision);
      const options = {
        label: group,
        dims,
        precision,
        x: x.buffer,
        w: w.buffer,
        b: b.buffer,
        y,
      };
      const step = ort
        ? await createOrtStep(env, options)
        : await createTileStep(env, options);
      const reference = linearReference(pool, dims, precision);
      return stepsBench(env, {
        steps: [step],
        check: () =>
          checkBuffer(env, y, precision, reference.indices, reference.expected),
        macs: dims.rows * dims.inner * dims.cols,
      });
    },
  };
};

export const convVariants = (plan: Plan): VariantDef[] => {
  const {
    convMap: map,
    convChannels: channels,
    projPixels: rows,
  } = plan.shapes;
  const best = bestPrecision(plan);
  const shipping: Precision = plan.shaderF16 ? "f16" : "f32";
  const large: LinearDims = {
    rows,
    inner: plan.shapes.projIn,
    cols: plan.shapes.projOut,
  };
  const small: LinearDims = {
    rows,
    inner: plan.shapes.projInSmall,
    cols: plan.shapes.projOut,
  };
  return [
    convVariant({ map, channels }, false, best),
    convVariant({ map, channels }, true, best),
    pointwiseVariant(large, false, best, true),
    pointwiseVariant(large, true, shipping, true),
    pointwiseVariant(small, false, best, false),
    pointwiseVariant(small, true, shipping, false),
  ];
};
