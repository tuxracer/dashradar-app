import { createComputeStep } from "../device";
import { gelu, geluPolynomialMaxError, isHalf, randomArray } from "../numeric";
import type { ComputeStep, Precision, VariantDef } from "../types";
import { geluPass, residualPass, type LinearDims } from "../wgsl/linear";
import {
  createTileStep,
  linearDataKey,
  linearReference,
  linearTensors,
} from "./linear";
import {
  allPrecisions,
  bestPrecision,
  checkBuffer,
  stepsBench,
  type Plan,
} from "./shared";

const VEC4 = "array<vec4<st>>";

type EpilogueKind = "gelu" | "residual";

/**
 * A linear with its epilogue in the same pass, or as a second elementwise pass
 * over the output. The residual form keeps a LayerScale multiply for
 * generality; the shipping export has already folded that into the weights.
 */
const epilogueVariant = (
  dims: LinearDims,
  kind: EpilogueKind,
  fused: boolean,
  precision: Precision,
  quick: boolean,
): VariantDef => {
  const group =
    kind === "gelu"
      ? `fc1-gelu-${dims.inner}x${dims.cols}`
      : `fc2-residual-${dims.inner}x${dims.cols}`;
  const what =
    kind === "gelu"
      ? "bias and exact GELU (erf by the Abramowitz and Stegun 7.1.26 polynomial)"
      : "bias, LayerScale multiply and residual add";
  return {
    id: `${group}/${fused ? "fused" : "separate"}/${precision}`,
    group,
    description: `Linear ${dims.inner} to ${dims.cols} with ${what} ${fused ? "in the same pass" : "as a second pass"}.`,
    params: {
      epilogue: kind,
      fused,
      precision,
      dispatches: fused ? 1 : 2,
      ...dims,
    },
    quick,
    build: async (env) => {
      const { pool } = env;
      const key = linearDataKey(dims);
      const { x, w, b } = linearTensors(pool, dims, precision, "packed");
      const y = pool.scratch(
        `epilogue:${kind}:y`,
        dims.rows * dims.cols,
        precision,
      );
      const layerScale = pool.tensor(`${key}:ls`, precision, () =>
        randomArray(`ls:${key}`, dims.cols, 0.5, 1),
      );
      const residual = pool.tensor(`${key}:res`, precision, () =>
        randomArray(`res:${key}`, dims.rows * dims.cols, 1),
      );
      const base = {
        label: group,
        dims,
        precision,
        x: x.buffer,
        w: w.buffer,
        b: b.buffer,
        y,
      };

      let steps: ComputeStep[];
      if (fused) {
        steps = [
          await createTileStep(env, {
            ...base,
            epilogue: kind === "gelu" ? "gelu" : "none",
            residual:
              kind === "residual"
                ? { layerScale: layerScale.buffer, input: residual.buffer }
                : undefined,
          }),
        ];
      } else {
        const second =
          kind === "gelu"
            ? await createComputeStep(env, {
                label: `${group}/gelu`,
                precision,
                bindings: [
                  {
                    kind: "storage",
                    name: "y",
                    type: VEC4,
                    buffer: y,
                    writable: true,
                  },
                ],
                body: geluPass((dims.rows * dims.cols) / 4),
                dispatch: [Math.ceil((dims.rows * dims.cols) / 4 / 64), 1, 1],
              })
            : await createComputeStep(env, {
                label: `${group}/residual`,
                precision,
                bindings: [
                  {
                    kind: "storage",
                    name: "ls",
                    type: VEC4,
                    buffer: layerScale.buffer,
                  },
                  {
                    kind: "storage",
                    name: "res",
                    type: VEC4,
                    buffer: residual.buffer,
                  },
                  {
                    kind: "storage",
                    name: "y",
                    type: VEC4,
                    buffer: y,
                    writable: true,
                  },
                ],
                body: residualPass(dims.rows, dims.cols / 4),
                dispatch: [
                  Math.ceil(dims.cols / 4 / 8),
                  Math.ceil(dims.rows / 8),
                  1,
                ],
              });
        steps = [await createTileStep(env, base), second];
      }

      const expected = pool.memo(
        `epilogue:${kind}:${isHalf(precision)}`,
        () => {
          const linear = linearReference(pool, dims, precision);
          return linear.indices.map((index, slot) => {
            const value = linear.expected[slot] ?? NaN;
            return kind === "gelu"
              ? gelu(value)
              : value * (layerScale.values[index % dims.cols] ?? 0) +
                  (residual.values[index] ?? 0);
          });
        },
      );
      const { indices } = linearReference(pool, dims, precision);
      return stepsBench(env, {
        steps,
        check: () => checkBuffer(env, y, precision, indices, expected),
        macs: dims.rows * dims.inner * dims.cols,
        params:
          kind === "gelu"
            ? { geluPolynomialMaxError: geluPolynomialMaxError() }
            : {},
      });
    },
  };
};

export const epilogueVariants = (plan: Plan): VariantDef[] => {
  const { tokens: rows, width, hidden } = plan.shapes;
  const expand: LinearDims = { rows, inner: width, cols: hidden };
  const reduce: LinearDims = { rows, inner: hidden, cols: width };
  const best = bestPrecision(plan);
  return allPrecisions(plan).flatMap((precision) =>
    [true, false].flatMap((fused) => [
      epilogueVariant(expand, "gelu", fused, precision, precision === best),
      epilogueVariant(reduce, "residual", fused, precision, precision === best),
    ]),
  );
};
