import {
  DEFAULT_LAYER_NORM_ROWS_PER_GROUP,
  MAX_ROWS_PER_GROUP,
} from "./consts";
import type { OverrideOptions, Rewrite, Rewriter } from "./types";
import {
  escapeRegExp,
  removeLines,
  rowsToGroups,
  splitAtEntryPoint,
} from "./wgsl";

const SHARED_SUMS = [
  "var<workgroup> sum_shared : array<f32_val_t, workgroup_size_x>;\n",
  "var<workgroup> sum_squared_shared : array<f32_val_t, workgroup_size_x>;\n",
];

const REDUCTION = `workgroupBarrier();
var reduce_size : u32 = workgroup_size_x;
for (var curr_size = reduce_size >> 1;  curr_size > 0; curr_size = reduce_size >> 1) {
 reduce_size = curr_size + (reduce_size & 1);
 if (ix < curr_size) {
  sum_shared[ix] += sum_shared[ix + reduce_size];
  sum_squared_shared[ix] += sum_squared_shared[ix + reduce_size];
 }
 workgroupBarrier();
}
let sum = sum_shared[0];
let square_sum = sum_squared_shared[0];
`;

const STATEMENT = "[^\\n]+;\\n";
const BODY_END = "\\s*\\}\\s*$";

/**
 * The body onnxruntime-web 1.31.1 generates for LayerNormalization, with the
 * three statements that vary by variant (simplified, bias, f16) captured so
 * the replacement reuses them verbatim. Extra outputs (mean, inverse standard
 * deviation) add lines and so fail the match on purpose.
 */
const LAYER_NORM_BODY = new RegExp(
  escapeRegExp(`let ix = local_idx;
let iy = workgroup_idx;
`) +
    "(?:if \\(iy >= uniforms\\.norm_count\\) \\{ return; \\}\\n)?" +
    escapeRegExp(`let norm_size_vectorized: u32 = uniforms.norm_size / uniforms.components;
var stride = norm_size_vectorized / workgroup_size_x;
let offset = ix * stride + iy * norm_size_vectorized;
let offset1d = stride * ix;
sum_shared[ix] = f32_val_t(0);
sum_squared_shared[ix] = f32_val_t(0);
if (ix == workgroup_size_x - 1) {
 stride = norm_size_vectorized - stride * ix;
}
for (var i: u32 = 0; i < stride; i++) {
 let input_value = x[offset + i];
 let f32_value = f32_val_t(input_value);
 sum_shared[ix] += f32_value;
 sum_squared_shared[ix] += f32_value * f32_value;
}
${REDUCTION}`) +
    `(let mean = ${STATEMENT})(let inv_std_dev = ${STATEMENT})` +
    escapeRegExp("for (var i: u32 = 0; i < stride; i++) {\n") +
    `( let output_value = ${STATEMENT})` +
    escapeRegExp(" y[offset + i]=output_value;\n};\n") +
    BODY_END,
);

/** The same for SkipLayerNormalization: the summed input and the final write vary. */
const SKIP_LAYER_NORM_BODY = new RegExp(
  escapeRegExp(`let ix = local_idx;
let iy = global_idx / workgroup_size_x;
let hidden_size_vectorized: u32 = uniforms.hidden_size / uniforms.components;
var stride = hidden_size_vectorized / workgroup_size_x;
let offset = ix * stride + iy * hidden_size_vectorized;
let offset1d = stride * ix;
if (ix == workgroup_size_x - 1) {
 stride = hidden_size_vectorized - stride * ix;
}
for (var i: u32 = 0; i < stride; i++) {
 let skip_offset = (offset + i) % (uniforms.skip_size / uniforms.components);
 let skip_value = skip[skip_offset];
 let input_value = x[offset + i];
`) +
    `( let value = ${STATEMENT})` +
    escapeRegExp(` output[offset + i] = value;
 let f32_value = f32_val_t(value);
 sum_shared[ix] += f32_value;
 sum_squared_shared[ix] += f32_value * f32_value;
}
${REDUCTION}`) +
    `(let mean = ${STATEMENT})(let inv_std_dev = ${STATEMENT})` +
    escapeRegExp("for (var i: u32 = 0; i < stride; i++) {\n") +
    ` output\\[offset \\+ i\\] = (${STATEMENT})` +
    escapeRegExp("};\n") +
    BODY_END,
);

const STORED_SUM = "output[offset + i]";

const rowsPerGroupOf = (options: OverrideOptions): number | undefined => {
  const rows =
    options.layerNormRowsPerGroup ?? DEFAULT_LAYER_NORM_ROWS_PER_GROUP;
  return Number.isInteger(rows) && rows >= 1 && rows <= MAX_ROWS_PER_GROUP
    ? rows
    : undefined;
};

/** Entry point header shared by both replacements: one invocation owns one row. */
const rowEntry = (rowsPerGroup: number): string =>
  `@compute @workgroup_size(${rowsPerGroup}, 1, 1)
fn main(@builtin(global_invocation_id) global_id : vec3<u32>,
        @builtin(num_workgroups) num_workgroups : vec3<u32>) {
let iy = global_id.y * num_workgroups.x * ${rowsPerGroup}u + global_id.x;
`;

type Prepared = {
  declarations: string;
  captures: string[];
  rowsPerGroup: number;
};

const prepare = (
  source: string,
  body: RegExp,
  options: OverrideOptions,
): Prepared | string => {
  const rowsPerGroup = rowsPerGroupOf(options);
  if (rowsPerGroup === undefined) {
    return `layerNormRowsPerGroup must be an integer from 1 to ${MAX_ROWS_PER_GROUP}`;
  }
  const parts = splitAtEntryPoint(source);
  if (!parts) {
    return "expected exactly one @compute entry point";
  }
  const declarations = removeLines(parts.declarations, SHARED_SUMS);
  if (declarations === undefined) {
    return "the shared-memory sum declarations are not the ones expected";
  }
  const match = body.exec(parts.entry);
  if (!match) {
    return "the entry point body is not the variant this override was written against";
  }
  return { declarations, captures: match.slice(1), rowsPerGroup };
};

/**
 * LayerNormalization without workgroup memory or barriers: each invocation
 * sums one whole row and writes it. Sums stay in f32 as in the original, but
 * are added in row order instead of by a 64-way tree, so results differ from
 * the stock shader in the last bits.
 */
export const rewriteLayerNorm: Rewriter = (source, options): Rewrite => {
  const prepared = prepare(source, LAYER_NORM_BODY, options);
  if (typeof prepared === "string") {
    return { ok: false, reason: prepared };
  }
  const [mean, invStdDev, outputValue] = prepared.captures;
  const code = `${prepared.declarations}${rowEntry(prepared.rowsPerGroup)}if (iy >= uniforms.norm_count) { return; }
let norm_size_vectorized: u32 = uniforms.norm_size / uniforms.components;
let offset = iy * norm_size_vectorized;
let offset1d = 0u;
var sum = f32_val_t(0);
var square_sum = f32_val_t(0);
for (var i: u32 = 0; i < norm_size_vectorized; i++) {
 let f32_value = f32_val_t(x[offset + i]);
 sum += f32_value;
 square_sum += f32_value * f32_value;
}
${mean}${invStdDev}for (var i: u32 = 0; i < norm_size_vectorized; i++) {
${outputValue} y[offset + i]=output_value;
}
}
`;
  return {
    ok: true,
    code,
    remapDispatch: rowsToGroups(prepared.rowsPerGroup),
  };
};

/**
 * SkipLayerNormalization the same way. This program has no row-count uniform,
 * and the runtime binds whole pooled buffers that can be longer than the
 * tensor, so the overshoot rows of the last workgroup are bounded by buffer
 * length instead: a row is skipped unless it fits in both buffers entirely,
 * and a spare row that does fit lands in padding nothing reads. The original
 * parks x + skip in the output and reads it back; this recomputes it.
 */
export const rewriteSkipLayerNorm: Rewriter = (source, options): Rewrite => {
  const prepared = prepare(source, SKIP_LAYER_NORM_BODY, options);
  if (typeof prepared === "string") {
    return { ok: false, reason: prepared };
  }
  const [value, mean, invStdDev, normalized] = prepared.captures;
  const summed = ` let skip_value = skip[(offset + i) % skip_size_vectorized];
 let input_value = x[offset + i];
${value}`;
  const code = `${prepared.declarations}${rowEntry(prepared.rowsPerGroup)}let hidden_size_vectorized: u32 = uniforms.hidden_size / uniforms.components;
let skip_size_vectorized: u32 = uniforms.skip_size / uniforms.components;
let offset = iy * hidden_size_vectorized;
let offset1d = 0u;
if (offset + hidden_size_vectorized > min(arrayLength(&x), arrayLength(&output))) { return; }
var sum = f32_val_t(0);
var square_sum = f32_val_t(0);
for (var i: u32 = 0; i < hidden_size_vectorized; i++) {
${summed} let f32_value = f32_val_t(value);
 sum += f32_value;
 square_sum += f32_value * f32_value;
}
${mean}${invStdDev}for (var i: u32 = 0; i < hidden_size_vectorized; i++) {
${summed} output[offset + i] = ${normalized.split(STORED_SUM).join("value")}}
}
`;
  return {
    ok: true,
    code,
    remapDispatch: rowsToGroups(prepared.rowsPerGroup),
  };
};
