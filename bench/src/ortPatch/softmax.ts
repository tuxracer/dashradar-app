import { DEFAULT_SOFTMAX_ROWS_PER_GROUP } from "./consts";
import type { Rewrite, Rewriter } from "./types";
import {
  escapeRegExp,
  removeLines,
  rowsToGroups,
  splitAtEntryPoint,
} from "./wgsl";

const SHARED_STATE = [
  "var<workgroup> row_max_shared : x_value_t;\n",
  "var<workgroup> row_sum_shared : x_value_t;\n",
  "var<workgroup> thread_max_scalar_shared : array<x_element_t, 64>;\n",
  "var<workgroup> thread_sum_scalar_shared : array<x_element_t, 64>;\n",
];

/**
 * The body onnxruntime-web 1.31.1 generates for Softmax with 64 threads per
 * row. Captured: the starting maximum (its literal differs between f32 and
 * f16), and how one packed value reduces to its largest lane and to the sum
 * of its lanes, which differ by packing width.
 */
const SOFTMAX_BODY = new RegExp(
  escapeRegExp(`  let gindex = i32(global_idx);
  let lindex = i32(local_idx);
  const wg = 64;
  let row = gindex / wg;
  let cols = uniforms.packedCols;
  let row_stride : i32 = uniforms.packedCols;
`) +
    "(var thread_max = x_element_t\\([^\\n]+\\);\\n)" +
    escapeRegExp(`  var thread_sum = x_element_t(0.0);
  for (var col = lindex; col < cols; col += wg) {
    let value = getValue(row, col, row_stride);
`) +
    "(    let value_max = x_element_t\\([^\\n]+\\);\\n)" +
    escapeRegExp(`    let new_max = max(thread_max, value_max);
    let shifted_exp = exp(value - x_value_t(new_max));
    thread_sum = thread_sum * exp(thread_max - new_max) + `) +
    "(x_element_t\\([^\\n]+\\));\\n" +
    escapeRegExp(`    thread_max = new_max;
  }
  thread_max_scalar_shared[lindex] = thread_max;
  thread_sum_scalar_shared[lindex] = thread_sum;
  workgroupBarrier();
  for (var curr_size = wg >> 1; curr_size > 0; curr_size = curr_size >> 1) {
    if (lindex < curr_size) {
      let rhs_max = thread_max_scalar_shared[lindex + curr_size];
      let rhs_sum = thread_sum_scalar_shared[lindex + curr_size];
      let lhs_max = thread_max_scalar_shared[lindex];
      let lhs_sum = thread_sum_scalar_shared[lindex];
      let merged_max = max(lhs_max, rhs_max);
      thread_sum_scalar_shared[lindex] = lhs_sum * exp(lhs_max - merged_max) + rhs_sum * exp(rhs_max - merged_max);
      thread_max_scalar_shared[lindex] = merged_max;
    }
    workgroupBarrier();
  }
  if (lindex == 0) {
    row_max_shared = x_value_t(thread_max_scalar_shared[0]);
    row_sum_shared = x_value_t(thread_sum_scalar_shared[0]);
  }
  workgroupBarrier();
  for (var col = lindex; col < cols; col += wg) {
    var value = exp(getValue(row, col, row_stride) - row_max_shared) / row_sum_shared;
    // max operation protects against NaN since all values should be >=0
    value = max(value, x_value_t(0.0));
    setValue(row, col, row_stride, value);
  }
`) +
    "\\s*\\}\\s*$",
);

/**
 * Softmax without workgroup memory or barriers: each invocation owns one row,
 * finds its maximum, sums the shifted exponentials, then writes. The running
 * sum is f32 whatever the tensor type: one thread adding a whole row in f16
 * drops every term below half an ulp of the total, which the original avoids
 * only by merging 64 short partial sums. Results differ from the original in
 * the last bits.
 *
 * There is no row-count uniform, so the last workgroup's spare rows are
 * bounded by buffer length, exactly as in the SkipLayerNormalization rewrite.
 */
export const rewriteSoftmax: Rewriter = (source): Rewrite => {
  const parts = splitAtEntryPoint(source);
  if (!parts) {
    return { ok: false, reason: "expected exactly one @compute entry point" };
  }
  const declarations = removeLines(parts.declarations, SHARED_STATE);
  if (declarations === undefined) {
    return {
      ok: false,
      reason:
        "not the 64-thread shared-memory kernel (single-row or other variant)",
    };
  }
  const match = SOFTMAX_BODY.exec(parts.entry);
  if (!match) {
    return {
      ok: false,
      reason:
        "the entry point body is not the variant this override was written against",
    };
  }
  const [, startingMax, valueMax, laneSum] = match;
  const rows = DEFAULT_SOFTMAX_ROWS_PER_GROUP;
  const code = `${declarations}@compute @workgroup_size(${rows}, 1, 1)
fn main(@builtin(global_invocation_id) global_id : vec3<u32>,
        @builtin(num_workgroups) num_workgroups : vec3<u32>) {
  let row = i32(global_id.y * num_workgroups.x * ${rows}u + global_id.x);
  let cols = uniforms.packedCols;
  let row_stride : i32 = uniforms.packedCols;
  if (u32((row + 1) * cols) > min(arrayLength(&x), arrayLength(&result))) { return; }
${startingMax}  for (var col = 0; col < cols; col += 1) {
    let value = getValue(row, col, row_stride);
${valueMax}    thread_max = max(thread_max, value_max);
  }
  let row_max = x_value_t(thread_max);
  var thread_sum = 0.0f;
  for (var col = 0; col < cols; col += 1) {
    let shifted_exp = exp(getValue(row, col, row_stride) - row_max);
    thread_sum += f32(${laneSum});
  }
  let row_sum = x_value_t(x_element_t(thread_sum));
  for (var col = 0; col < cols; col += 1) {
    var value = exp(getValue(row, col, row_stride) - row_max) / row_sum;
    // max operation protects against NaN since all values should be >=0
    value = max(value, x_value_t(0.0));
    setValue(row, col, row_stride, value);
  }
}
`;
  return { ok: true, code, remapDispatch: rowsToGroups(rows) };
};
