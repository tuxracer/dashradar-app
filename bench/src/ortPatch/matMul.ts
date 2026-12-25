import type { Rewrite, Rewriter } from "./types";
import { escapeRegExp, splitAtEntryPoint } from "./wgsl";

const SHARED_TILE =
  /var<workgroup> mm_Asub: array<array<[^;\n]+;\nvar<workgroup> mm_Bsub: array<array<[^;\n]+;\n/;

/** Trailing read argument: MatMul passes its batch indices, Gemm has none. */
const EXTRA = "((?:, batchIndices)?)";

const LOOP_START = "  for (var t = 0; t < i32(num_tiles); t = t + 1) {\n";

const fillTiles = (readB: string): string =>
  escapeRegExp(`${LOOP_START}    for (var innerRow = 0; innerRow < rowPerThread; innerRow = innerRow + 1) {
      let inputRow = tileRow + innerRow;
      let inputCol = tileCol;
      mm_Asub[inputRow][inputCol] = mm_readA(batch, globalRow + innerRow, kStart / innerElementSize + inputCol`) +
  EXTRA +
  escapeRegExp(`);
    }
    for (var innerRow = 0; innerRow < 4; innerRow = innerRow + 1) {
      let inputRow = tileRowB + innerRow;
      let inputCol = tileCol;
     mm_Bsub[inputRow][inputCol] = mm_readB(batch, ${readB}`) +
  "\\1" +
  escapeRegExp(`);
    }
    kStart = kStart + tileInner;
    workgroupBarrier();
    for (var k = 0; k < tileInner / innerElementSize; k = k + 1) {
`);

const LOOP_END = escapeRegExp(`      }
    }
    workgroupBarrier();
  }
`);

/** Gemm with transB: B is stored [N, K], so each output column is a row of B. */
const ROW_MAJOR_B = new RegExp(
  fillTiles(
    "globalColStart + tileRowB + innerRow, kStart / innerElementSize + inputCol",
  ) +
    escapeRegExp(`      let BCached0 = mm_Bsub[tileCol * innerElementSize][k];
      let BCached1 =  mm_Bsub[tileCol * innerElementSize + 1][k];
      let BCached2 =  mm_Bsub[tileCol * innerElementSize + 2][k];
      let BCached3 = mm_Bsub[tileCol * innerElementSize + 3][k];
      for (var i = 0; i < rowPerThread; i = i + 1) {
        let ACached = mm_Asub[tileRow + i][k];
        acc[i].x += dot(ACached, BCached0);
        acc[i].y += dot(ACached, BCached1);
        acc[i].z += dot(ACached, BCached2);
        acc[i].w += dot(ACached, BCached3);
`) +
    LOOP_END,
);

/** MatMul: B is [K, N], read as one vec4 of output columns per row of K. */
const COLUMN_MAJOR_B = new RegExp(
  fillTiles("kStart + inputRow, globalCol") +
    escapeRegExp(`      let BCached0 = mm_Bsub[k * innerElementSize][tileCol];
      let BCached1 = mm_Bsub[k * innerElementSize + 1][tileCol];
      let BCached2 = mm_Bsub[k * innerElementSize + 2][tileCol];
      let BCached3 = mm_Bsub[k * innerElementSize + 3][tileCol];
      for (var i = 0; i < rowPerThread; i = i + 1) {
        let ACached = mm_Asub[tileRow + i][k];
        acc[i] = BCached0 * ACached.x + acc[i];
        acc[i] = BCached1 * ACached.y + acc[i];
        acc[i] = BCached2 * ACached.z + acc[i];
        acc[i] = BCached3 * ACached.w + acc[i];
`) +
    LOOP_END,
);

const readRows = (extra: string): string =>
  `      for (var i = 0; i < rowPerThread; i = i + 1) {
        let ACached = mm_readA(batch, globalRow + i, k${extra});`;

const rowMajorLoop = (extra: string): string =>
  `${LOOP_START}    for (var k = kStart / innerElementSize; k < (kStart + tileInner) / innerElementSize; k = k + 1) {
      let BCached0 = mm_readB(batch, globalCol * innerElementSize, k${extra});
      let BCached1 = mm_readB(batch, globalCol * innerElementSize + 1, k${extra});
      let BCached2 = mm_readB(batch, globalCol * innerElementSize + 2, k${extra});
      let BCached3 = mm_readB(batch, globalCol * innerElementSize + 3, k${extra});
${readRows(extra)}
        acc[i].x += dot(ACached, BCached0);
        acc[i].y += dot(ACached, BCached1);
        acc[i].z += dot(ACached, BCached2);
        acc[i].w += dot(ACached, BCached3);
      }
    }
    kStart = kStart + tileInner;
  }
`;

const columnMajorLoop = (extra: string): string =>
  `${LOOP_START}    for (var k = kStart / innerElementSize; k < (kStart + tileInner) / innerElementSize; k = k + 1) {
      let BCached0 = mm_readB(batch, k * innerElementSize, globalCol${extra});
      let BCached1 = mm_readB(batch, k * innerElementSize + 1, globalCol${extra});
      let BCached2 = mm_readB(batch, k * innerElementSize + 2, globalCol${extra});
      let BCached3 = mm_readB(batch, k * innerElementSize + 3, globalCol${extra});
${readRows(extra)}
        acc[i] = BCached0 * ACached.x + acc[i];
        acc[i] = BCached1 * ACached.y + acc[i];
        acc[i] = BCached2 * ACached.z + acc[i];
        acc[i] = BCached3 * ACached.w + acc[i];
      }
    }
    kStart = kStart + tileInner;
  }
`;

/**
 * The scalar kernel, used when K or N is not a multiple of 4. This model's
 * windowed attention is 257 tokens wide, so most of its MatMul runs land here.
 */
const SCALAR = new RegExp(
  escapeRegExp(`for (var t = 0; t < i32(num_tiles); t = t + 1) {
  for (var innerRow = 0; innerRow < i32(4); innerRow = innerRow + 1) {
    for (var innerCol = 0; innerCol < i32(4); innerCol = innerCol + 1) {
      let inputRow = tileRowA + innerRow;
      let inputCol = tileColA + innerCol;
      mm_Asub[inputRow][inputCol] = mm_readA(batch, globalRowStart + inputRow, kStart + inputCol`) +
    EXTRA +
    escapeRegExp(`);

    }
  }
  for (var innerRow = 0; innerRow < i32(4); innerRow = innerRow + 1) {
    for (var innerCol = 0; innerCol < i32(colPerThread); innerCol = innerCol + 1) {
      let inputRow = tileRowB + innerRow;
      let inputCol = tileCol + innerCol;
           mm_Bsub[inputRow][inputCol] = mm_readB(batch, kStart + inputRow, globalColStart + inputCol`) +
    "\\1" +
    escapeRegExp(`);

     }
  }
  kStart = kStart + tileInner;
  workgroupBarrier();
var BCached: array<a_element_t, colPerThread>;
  for (var k = 0; k < tileInner; k = k + 1) {
    for (var inner = 0; inner < i32(colPerThread); inner = inner + 1) {
      BCached[inner] = mm_Bsub[k][tileCol + inner];
    }
    for (var innerRow = 0; innerRow < i32(rowPerThread); innerRow = innerRow + 1) {
      let ACached = mm_Asub[tileRow + innerRow][k];
      for (var innerCol = 0; innerCol < i32(colPerThread); innerCol = innerCol + 1) {
        acc[innerRow][innerCol] = acc[innerRow][innerCol] + ACached * BCached[innerCol];
      }
    }
  }
  workgroupBarrier();
}
`),
);

const scalarLoop = (extra: string): string =>
  `for (var t = 0; t < i32(num_tiles); t = t + 1) {
  for (var k = kStart; k < kStart + tileInner; k = k + 1) {
    var BCached: array<a_element_t, colPerThread>;
    for (var inner = 0; inner < i32(colPerThread); inner = inner + 1) {
      BCached[inner] = mm_readB(batch, k, globalCol + inner${extra});
    }
    for (var innerRow = 0; innerRow < i32(rowPerThread); innerRow = innerRow + 1) {
      let ACached = mm_readA(batch, globalRow + innerRow, k${extra});
      for (var innerCol = 0; innerCol < i32(colPerThread); innerCol = innerCol + 1) {
        acc[innerRow][innerCol] = acc[innerRow][innerCol] + ACached * BCached[innerCol];
      }
    }
  }
  kStart = kStart + tileInner;
}
`;

const VARIANTS = [
  { pattern: ROW_MAJOR_B, loop: rowMajorLoop },
  { pattern: COLUMN_MAJOR_B, loop: columnMajorLoop },
  { pattern: SCALAR, loop: scalarLoop },
] as const;

/**
 * The packed Gemm and MatMul without the shared 32x32 tile and its two
 * barriers per 32 of K: every invocation reads its own four rows of A and four
 * columns of B straight from the bound buffers. Workgroup size, dispatch
 * counts and the order terms are accumulated in are all unchanged, so the
 * arithmetic is the original's. Only the read path differs, and it keeps the
 * original's bounds-checked readers.
 *
 * The other kernels the runtime can pick for the same labels (naive, GEMV,
 * subgroup) have no shared tile, do not match, and are left alone.
 */
export const rewritePackedMatMul: Rewriter = (source): Rewrite => {
  const parts = splitAtEntryPoint(source);
  if (!parts) {
    return { ok: false, reason: "expected exactly one @compute entry point" };
  }
  if (!SHARED_TILE.test(parts.declarations)) {
    return {
      ok: false,
      reason: "not the shared-tile kernel",
    };
  }
  for (const { pattern, loop } of VARIANTS) {
    const match = pattern.exec(parts.entry);
    if (match) {
      const entry =
        parts.entry.slice(0, match.index) +
        loop(match[1]) +
        parts.entry.slice(match.index + match[0].length);
      return {
        ok: true,
        code: parts.declarations.replace(SHARED_TILE, "") + entry,
      };
    }
  }
  return {
    ok: false,
    reason: "the tile loop is not a variant this override was written against",
  };
};
