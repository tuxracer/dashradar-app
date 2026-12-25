import { LAYER_NORM_EPSILON } from "../consts";
import { wgslFloat } from "../numeric";

export type NormDims = { rows: number; width: number };

const constants = ({ rows, width }: NormDims): string => `
const N = ${rows}u;
const C = ${width}u;
const C4 = ${width / 4}u;
const EPSILON = ${wgslFloat(LAYER_NORM_EPSILON)};`;

/** Mean and variance are summed in f32 at every precision, as the runtime also does. */
const ROW_STATS = `
  var sum = vec4<f32>(0.0);
  var squares = vec4<f32>(0.0);
  for (var i = 0u; i < C4; i++) {
    let value = vec4<f32>(x[row * C4 + i]);
    sum += value;
    squares += value * value;
  }
  let mean = (sum.x + sum.y + sum.z + sum.w) / f32(C);
  let inv_std = inverseSqrt((squares.x + squares.y + squares.z + squares.w) / f32(C) - mean * mean + EPSILON);`;

/** One invocation per row: a loop for the statistics, then a loop that writes the row. */
export const rowLoopNorm = (dims: NormDims, workgroup: number): string => `
${constants(dims)}
@compute @workgroup_size(${workgroup})
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let row = gid.x;
  if (row >= N) { return; }
${ROW_STATS}
  for (var i = 0u; i < C4; i++) {
    let value = vec4<f32>(x[row * C4 + i]);
    y[row * C4 + i] = vec4<st>((value - mean) * inv_std * vec4<f32>(gamma[i]) + vec4<f32>(beta[i]));
  }
}`;

/** One invocation per row writing only (mean, 1/std); 8 bytes per row for the next pass to read. */
export const rowStats = (dims: NormDims, workgroup: number): string => `
${constants(dims)}
@compute @workgroup_size(${workgroup})
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let row = gid.x;
  if (row >= N) { return; }
${ROW_STATS}
  stats[row] = vec2<f32>(mean, inv_std);
}`;

/** One invocation per output vec4, reading its row's statistics and recomputing nothing. */
export const elementwiseNorm = (dims: NormDims): string => `
${constants(dims)}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let row = gid.y;
  if (gid.x >= C4 || row >= N) { return; }
  let stat = stats[row];
  let value = vec4<f32>(x[row * C4 + gid.x]);
  y[row * C4 + gid.x] = vec4<st>((value - stat.x) * stat.y * vec4<f32>(gamma[gid.x]) + vec4<f32>(beta[gid.x]));
}`;

export const ORT_NORM_WORKGROUP = 64;

/**
 * onnxruntime 1.31.1's generic LayerNormalization (layer_norm.cc): one
 * 64-thread workgroup per row, each thread summing a chunk into workgroup
 * memory, a tree reduction with a barrier per level (seven in all), then each
 * thread rewriting its chunk. The chunking is copied as written, including the
 * last thread taking the remainder: at width 384 that is 1 vec4 for threads 0
 * to 62 and 33 for thread 63. Dimensions are constants where the runtime uses
 * uniforms.
 */
export const ortNorm = (dims: NormDims): string => `
const norm_count = ${dims.rows}u;
const norm_size = ${dims.width}u;
const components = 4u;
const epsilon = ${wgslFloat(LAYER_NORM_EPSILON)};
const workgroup_size_x = ${ORT_NORM_WORKGROUP}u;
alias f32_val_t = vec4<f32>;
var<workgroup> sum_shared: array<f32_val_t, workgroup_size_x>;
var<workgroup> sum_squared_shared: array<f32_val_t, workgroup_size_x>;

@compute @workgroup_size(workgroup_size_x, 1, 1)
fn main(
  @builtin(local_invocation_index) local_idx: u32,
  @builtin(workgroup_id) workgroup_id: vec3<u32>,
) {
  let ix = local_idx;
  let iy = workgroup_id.x;
  if (iy >= norm_count) { return; }
  let norm_size_vectorized: u32 = norm_size / components;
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
  workgroupBarrier();
  var reduce_size: u32 = workgroup_size_x;
  for (var curr_size = reduce_size >> 1; curr_size > 0; curr_size = reduce_size >> 1) {
    reduce_size = curr_size + (reduce_size & 1);
    if (ix < curr_size) {
      sum_shared[ix] += sum_shared[ix + reduce_size];
      sum_squared_shared[ix] += sum_squared_shared[ix + reduce_size];
    }
    workgroupBarrier();
  }
  let sum = sum_shared[0];
  let square_sum = sum_squared_shared[0];
  let mean = (sum.x + sum.y + sum.z + sum.w) / f32(norm_size);
  let inv_std_dev = inverseSqrt((square_sum.x + square_sum.y + square_sum.z + square_sum.w) / f32(norm_size) - mean * mean + epsilon);
  for (var i: u32 = 0; i < stride; i++) {
    let output_value = (f32_val_t(x[offset + i]) - mean) * inv_std_dev * f32_val_t(gamma[offset1d + i]) + f32_val_t(beta[offset1d + i]);
    y[offset + i] = vec4<st>(output_value);
  }
}`;
