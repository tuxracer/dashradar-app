import { describe, expect, it } from "vitest";
import {
  GEMM_WGSL,
  LAYER_NORM_WGSL,
  MAT_MUL_SCALAR_WGSL,
  MAT_MUL_WGSL,
  SKIP_LAYER_NORM_WGSL,
  SOFTMAX_WGSL,
} from "./fixtures";
import { rewriteLayerNorm, rewriteSkipLayerNorm } from "./layerNorm";
import { rewritePackedMatMul } from "./matMul";
import { rewriteSoftmax } from "./softmax";
import type { Rewriter } from "./types";
import { rowsToGroups } from "./wgsl";

/** How the runtime spells the same program for an fp16 tensor: element types only. */
const asF16 = (wgsl: string): string =>
  `enable f16;\n${wgsl
    .replace(/array<(vec\d<)?f32(>?)>/g, "array<$1f16$2>")
    .replace(
      /alias ((?!norm_)\w+_(?:value|element)_t) = (vec\d<)?f32(>?);/g,
      "alias $1 = $2f16$3;",
    )}`;

const CASES: readonly (readonly [string, Rewriter, string])[] = [
  ["LayerNorm", rewriteLayerNorm, LAYER_NORM_WGSL],
  ["SkipLayerNorm", rewriteSkipLayerNorm, SKIP_LAYER_NORM_WGSL],
  ["Gemm", rewritePackedMatMul, GEMM_WGSL],
  ["MatMul", rewritePackedMatMul, MAT_MUL_WGSL],
  ["scalar MatMul", rewritePackedMatMul, MAT_MUL_SCALAR_WGSL],
  ["Softmax", rewriteSoftmax, SOFTMAX_WGSL],
];

/** Everything up to the first alias: the bindings and the uniform struct. */
const interfaceOf = (wgsl: string): string =>
  wgsl.slice(wgsl.indexOf("@group"), wgsl.indexOf("alias "));

describe.each(CASES)("%s rewrite", (_label, rewrite, source) => {
  it.each([
    ["fp32", source],
    ["fp16", asF16(source)],
  ])("drops shared memory and keeps the %s interface", (_name, wgsl) => {
    const result = rewrite(wgsl, {});
    if (!result.ok) {
      throw new Error(result.reason);
    }
    expect(result.code).not.toContain("workgroupBarrier");
    expect(result.code).not.toContain("var<workgroup>");
    expect(interfaceOf(result.code)).toBe(interfaceOf(wgsl));
    expect(result.code.startsWith("enable f16;")).toBe(
      wgsl.startsWith("enable f16;"),
    );
  });

  it("refuses a body it was not written against", () => {
    const changed = source.replace(
      "workgroupBarrier();",
      "workgroupBarrier();\nlet unexpected = 1;",
    );
    expect(rewrite(changed, {}).ok).toBe(false);
  });
});

describe("rewriteLayerNorm", () => {
  it("refuses a variant with extra outputs", () => {
    const withMean = LAYER_NORM_WGSL.replace(
      "};\n\n}",
      "};\nif (ix == 0) {\n  mean_output[iy]=mean;\n}\n\n}",
    );
    expect(withMean).not.toBe(LAYER_NORM_WGSL);
    expect(rewriteLayerNorm(withMean, {}).ok).toBe(false);
  });

  it("rejects a workgroup size no device is required to support", () => {
    expect(
      rewriteLayerNorm(LAYER_NORM_WGSL, { layerNormRowsPerGroup: 1_024 }).ok,
    ).toBe(false);
  });
});

describe("rowsToGroups", () => {
  it.each([
    [1, 1, 1],
    [100, 1, 1],
    [1_028, 1, 1],
    [65_535, 1, 1],
    [3_000, 3_000, 1],
    [400, 400, 400],
  ])("covers every row of a %i x %i x %i dispatch within limits", (x, y, z) => {
    const rowsPerGroup = 64;
    const [groupsX, groupsY, groupsZ] = rowsToGroups(rowsPerGroup)(x, y, z);
    expect(groupsX * groupsY * groupsZ * rowsPerGroup).toBeGreaterThanOrEqual(
      x * y * z,
    );
    expect(Math.max(groupsX, groupsY, groupsZ)).toBeLessThanOrEqual(65_535);
  });
});
