/**
 * WGSL exactly as onnxruntime-web 1.31.1 generated it for the fp32 detector
 * on a device with the subgroups feature, captured from a live session. The
 * rewriters match this text literally, so these are the reference they are
 * tested against; regenerate them when the runtime is upgraded.
 */

export const LAYER_NORM_WGSL = `enable subgroups;
const workgroup_size_x: u32 = 64;
const workgroup_size_y: u32 = 1;
const workgroup_size_z: u32 = 1;
@group(0) @binding(0) var<storage, read> x: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read> scale: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> bias: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> y: array<vec4<f32>>;
struct Uniforms {
  components: u32,
  norm_count: u32,
  norm_size: u32,
  norm_size_vectorized: u32,
  epsilon: f32
};
@group(0) @binding(4) var<uniform> uniforms: Uniforms;

alias x_value_t = vec4<f32>;
alias x_element_t = f32;
alias y_value_t = vec4<f32>;

alias norm_element_t = f32;
alias norm_value_t = vec4<norm_element_t>;
alias f32_val_t = vec4<f32>;
var<workgroup> sum_shared : array<f32_val_t, workgroup_size_x>;
var<workgroup> sum_squared_shared : array<f32_val_t, workgroup_size_x>;
@compute @workgroup_size(workgroup_size_x, workgroup_size_y, workgroup_size_z)
fn main(@builtin(global_invocation_id) global_id : vec3<u32>,
        @builtin(workgroup_id) workgroup_id : vec3<u32>,
        @builtin(local_invocation_index) local_idx : u32,
        @builtin(local_invocation_id) local_id : vec3<u32>,
        @builtin(subgroup_invocation_id) sg_id : u32,
        @builtin(subgroup_size) sg_size : u32,
        @builtin(num_workgroups) num_workgroups : vec3<u32>) {
  let workgroup_idx = workgroup_id.z * num_workgroups[0] * num_workgroups[1] + workgroup_id.y * num_workgroups[0] + workgroup_id.x;
  let global_idx = workgroup_idx * (workgroup_size_x * workgroup_size_y * workgroup_size_z) + local_idx;
let ix = local_idx;
let iy = workgroup_idx;
let norm_size_vectorized: u32 = uniforms.norm_size / uniforms.components;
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
let mean = (sum.x + sum.y + sum.z + sum.w) / f32(uniforms.norm_size);
let inv_std_dev = inverseSqrt((square_sum.x + square_sum.y + square_sum.z + square_sum.w) / f32(uniforms.norm_size) - mean * mean + uniforms.epsilon);
for (var i: u32 = 0; i < stride; i++) {
 let output_value = y_value_t((norm_value_t(x[offset + i]) - norm_element_t(mean) ) * norm_element_t(inv_std_dev)) * scale[offset1d + i] + bias[offset1d + i];
 y[offset + i]=output_value;
};

}
`;

export const SKIP_LAYER_NORM_WGSL = `enable subgroups;
const workgroup_size_x: u32 = 64;
const workgroup_size_y: u32 = 1;
const workgroup_size_z: u32 = 1;
@group(0) @binding(0) var<storage, read> x: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read> skip: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> gamma: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> beta: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> output: array<vec4<f32>>;
struct Uniforms {
  components: u32,
  hidden_size: u32,
  epsilon: f32,
  skip_size: u32
};
@group(0) @binding(5) var<uniform> uniforms: Uniforms;

alias x_value_t = vec4<f32>;
alias x_element_t = f32;

alias f32_val_t = vec4<f32>;
var<workgroup> sum_shared : array<f32_val_t, workgroup_size_x>;
var<workgroup> sum_squared_shared : array<f32_val_t, workgroup_size_x>;
@compute @workgroup_size(workgroup_size_x, workgroup_size_y, workgroup_size_z)
fn main(@builtin(global_invocation_id) global_id : vec3<u32>,
        @builtin(workgroup_id) workgroup_id : vec3<u32>,
        @builtin(local_invocation_index) local_idx : u32,
        @builtin(local_invocation_id) local_id : vec3<u32>,
        @builtin(subgroup_invocation_id) sg_id : u32,
        @builtin(subgroup_size) sg_size : u32,
        @builtin(num_workgroups) num_workgroups : vec3<u32>) {
  let workgroup_idx = workgroup_id.z * num_workgroups[0] * num_workgroups[1] + workgroup_id.y * num_workgroups[0] + workgroup_id.x;
  let global_idx = workgroup_idx * (workgroup_size_x * workgroup_size_y * workgroup_size_z) + local_idx;
let ix = local_idx;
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
 let value = input_value + skip_value;
 output[offset + i] = value;
 let f32_value = f32_val_t(value);
 sum_shared[ix] += f32_value;
 sum_squared_shared[ix] += f32_value * f32_value;
}
workgroupBarrier();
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
let mean = (sum.x + sum.y + sum.z + sum.w) / f32(uniforms.hidden_size);
let inv_std_dev = inverseSqrt((square_sum.x + square_sum.y + square_sum.z + square_sum.w) / f32(uniforms.hidden_size) - mean * mean + uniforms.epsilon);
for (var i: u32 = 0; i < stride; i++) {
 output[offset + i] = (output[offset + i] - x_element_t(mean) ) * x_element_t(inv_std_dev) * gamma[offset1d + i] + beta[offset1d + i] ;
};

}
`;

export const GEMM_WGSL = `enable subgroups;
const workgroup_size_x: u32 = 8;
const workgroup_size_y: u32 = 8;
const workgroup_size_z: u32 = 1;
@group(0) @binding(0) var<storage, read> a: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read> b: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> c: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> output: array<vec4<f32>>;
struct Uniforms {
  a_shape: vec2<u32>,
  a_stride: u32,
  b_shape: vec2<u32>,
  b_stride: u32,
  c_shape: u32,
  output_shape: vec2<u32>,
  output_stride: u32,
  alpha: f32,
  beta: f32,
  dim_a_outer: u32,
  dim_b_outer: u32,
  dim_inner: u32,
  logical_dispatch_x: u32,
  logical_dispatch_y: u32,
  logical_dispatch_z: u32
};
@group(0) @binding(4) var<uniform> uniforms: Uniforms;

alias a_value_t = vec4<f32>;
alias a_indices_t = vec2<u32>;
alias a_element_t = f32;
fn i2o_a(indices : a_indices_t)->u32 {
  return indices[0] * uniforms.a_stride + indices[1];
}
fn get_a_by_indices(indices_fnarg: a_indices_t)->a_value_t {
  return a[i2o_a(indices_fnarg)];
}
alias b_value_t = vec4<f32>;
alias b_indices_t = vec2<u32>;
fn i2o_b(indices : b_indices_t)->u32 {
  return indices[0] * uniforms.b_stride + indices[1];
}
fn get_b_by_indices(indices_fnarg: b_indices_t)->b_value_t {
  return b[i2o_b(indices_fnarg)];
}
fn output_bi2o_c(indices : vec2<u32>)->u32 {
  return indices[1] % uniforms.c_shape;
}
alias output_value_t = vec4<f32>;
alias output_indices_t = vec2<u32>;
alias output_element_t = f32;
fn i2o_output(indices : output_indices_t)->u32 {
  return indices[0] * uniforms.output_stride + indices[1];
}
fn set_output_by_indices(indices: output_indices_t, value: output_value_t) {
  output[i2o_output(indices)]=value;
}

fn mm_readA(batch: i32, row: i32, colIn: i32 ) -> vec4<output_element_t> {
     var value = vec4<output_element_t>(0);
    let col = colIn * 4;
    if(row < i32(uniforms.dim_a_outer) && col < i32(uniforms.dim_inner)) {
        var a_indices: a_indices_t;
a_indices[0]=u32(row);
a_indices[1]=u32(colIn);
        value = get_a_by_indices(a_indices);
    }
    return value;
}

fn mm_readB(batch: i32, row: i32, colIn: i32 ) -> vec4<output_element_t> {
     var value = vec4<output_element_t>(0);
    let col = colIn * 4;
    if(row < i32(uniforms.dim_b_outer) && col < i32(uniforms.dim_inner)) {
        var b_indices: b_indices_t;
b_indices[0]=u32(row);
b_indices[1]=u32(colIn);
        value = get_b_by_indices(b_indices);
    }
    return value;
}

var<workgroup> mm_Asub: array<array<vec4<output_element_t>, 8>, 32>;
var<workgroup> mm_Bsub: array<array<vec4<output_element_t>, 8>, 32>;
const rowPerThread = 4;
const colPerThread = 4;
const innerElementSize = 4;
const tileInner = 32;
fn mm_write(batch: i32, row: i32, colIn: i32, valueIn: output_value_t) {
  let col = colIn * 4;
  if(row < i32(uniforms.dim_a_outer) && col < i32(uniforms.dim_b_outer)) {
    var value = valueIn;
    let coords = vec2(u32(row), u32(colIn));
    value += output_element_t(uniforms.beta) * output_value_t(c[output_bi2o_c(vec2(u32(row), u32(colIn)))]);
set_output_by_indices(coords, value);
  }
}

@compute @workgroup_size(workgroup_size_x, workgroup_size_y, workgroup_size_z)
fn main(@builtin(global_invocation_id) global_id : vec3<u32>,
        @builtin(workgroup_id) workgroup_id : vec3<u32>,
        @builtin(local_invocation_index) local_idx : u32,
        @builtin(local_invocation_id) local_id : vec3<u32>,
        @builtin(subgroup_invocation_id) sg_id : u32,
        @builtin(subgroup_size) sg_size : u32,
        @builtin(num_workgroups) num_workgroups : vec3<u32>) {
  let workgroup_idx = workgroup_id.z * num_workgroups[0] * num_workgroups[1] + workgroup_id.y * num_workgroups[0] + workgroup_id.x;
  let global_idx = workgroup_idx * (workgroup_size_x * workgroup_size_y * workgroup_size_z) + local_idx;
  let logical_workgroup_id_z = workgroup_idx / (uniforms.logical_dispatch_x * uniforms.logical_dispatch_y);
  let logical_workgroup_id_y = (workgroup_idx % (uniforms.logical_dispatch_x * uniforms.logical_dispatch_y)) / uniforms.logical_dispatch_x;
  let logical_workgroup_id_x = (workgroup_idx % (uniforms.logical_dispatch_x * uniforms.logical_dispatch_y)) % uniforms.logical_dispatch_x;
  let logical_workgroup_id = vec3u(logical_workgroup_id_x, logical_workgroup_id_y, logical_workgroup_id_z);
  const workgroupSize = vec3u(workgroup_size_x, workgroup_size_y, workgroup_size_z);
  let logical_global_id = logical_workgroup_id * workgroupSize + local_id;
  let localRow = i32(local_id.y);
  let tileRow = localRow * rowPerThread;
  let tileCol = i32(local_id.x);
  let globalRow = i32(logical_global_id.y) * rowPerThread;
  let globalCol = i32(logical_global_id.x);
  let globalRowStart = i32(logical_workgroup_id.y) * 32;
  let globalColStart = i32(logical_workgroup_id.x) * 32;
  var acc: array<vec4<output_element_t>, rowPerThread>;
  let num_tiles = (uniforms.dim_inner - 1) / tileInner + 1;
  var kStart = 0;
  let batch = i32(logical_global_id.z);
  let tileRowB = localRow * 4;
  for (var t = 0; t < i32(num_tiles); t = t + 1) {
    for (var innerRow = 0; innerRow < rowPerThread; innerRow = innerRow + 1) {
      let inputRow = tileRow + innerRow;
      let inputCol = tileCol;
      mm_Asub[inputRow][inputCol] = mm_readA(batch, globalRow + innerRow, kStart / innerElementSize + inputCol);
    }
    for (var innerRow = 0; innerRow < 4; innerRow = innerRow + 1) {
      let inputRow = tileRowB + innerRow;
      let inputCol = tileCol;
     mm_Bsub[inputRow][inputCol] = mm_readB(batch, globalColStart + tileRowB + innerRow, kStart / innerElementSize + inputCol);
    }
    kStart = kStart + tileInner;
    workgroupBarrier();
    for (var k = 0; k < tileInner / innerElementSize; k = k + 1) {
      let BCached0 = mm_Bsub[tileCol * innerElementSize][k];
      let BCached1 =  mm_Bsub[tileCol * innerElementSize + 1][k];
      let BCached2 =  mm_Bsub[tileCol * innerElementSize + 2][k];
      let BCached3 = mm_Bsub[tileCol * innerElementSize + 3][k];
      for (var i = 0; i < rowPerThread; i = i + 1) {
        let ACached = mm_Asub[tileRow + i][k];
        acc[i].x += dot(ACached, BCached0);
        acc[i].y += dot(ACached, BCached1);
        acc[i].z += dot(ACached, BCached2);
        acc[i].w += dot(ACached, BCached3);
      }
    }
    workgroupBarrier();
  }
  for (var innerRow = 0; innerRow < rowPerThread; innerRow = innerRow + 1) {
    mm_write(batch, globalRow + innerRow, globalCol, acc[innerRow]);
  }

}
`;

export const MAT_MUL_WGSL = `enable subgroups;
const workgroup_size_x: u32 = 8;
const workgroup_size_y: u32 = 8;
const workgroup_size_z: u32 = 1;
@group(0) @binding(0) var<storage, read> a: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read> b: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> output: array<vec4<f32>>;
struct Uniforms {
  a_shape: vec3<u32>,
  a_stride: vec2<u32>,
  b_shape: vec2<u32>,
  b_stride: u32,
  output_shape: vec3<u32>,
  output_stride: vec2<u32>,
  batch_dims_shape: u32,
  dim_a_outer: u32,
  dim_b_outer: u32,
  dim_inner: u32,
  logical_dispatch_x: u32,
  logical_dispatch_y: u32,
  logical_dispatch_z: u32,
  splits_per_batch: u32
};
@group(0) @binding(3) var<uniform> uniforms: Uniforms;

alias a_value_t = vec4<f32>;
alias a_indices_t = vec3<u32>;
alias a_element_t = f32;
fn i2o_a(indices : a_indices_t)->u32 {
  return indices[0] * uniforms.a_stride[0] + indices[1] * uniforms.a_stride[1] + indices[2];
}
fn get_a_by_indices(indices_fnarg: a_indices_t)->a_value_t {
  return a[i2o_a(indices_fnarg)];
}
alias b_value_t = vec4<f32>;
alias b_indices_t = vec2<u32>;
fn i2o_b(indices : b_indices_t)->u32 {
  return indices[0] * uniforms.b_stride + indices[1];
}
fn get_b_by_indices(indices_fnarg: b_indices_t)->b_value_t {
  return b[i2o_b(indices_fnarg)];
}
alias output_value_t = vec4<f32>;
alias output_indices_t = vec3<u32>;
alias output_element_t = f32;
fn i2o_output(indices : output_indices_t)->u32 {
  return indices[0] * uniforms.output_stride[0] + indices[1] * uniforms.output_stride[1] + indices[2];
}
fn set_output_by_indices(indices: output_indices_t, value: output_value_t) {
  output[i2o_output(indices)]=value;
}
alias batch_dims_indices_t = u32;

fn mm_readA(batch: i32, row: i32, colIn: i32 , batch_indices: batch_dims_indices_t) -> vec4<output_element_t> {
     var value = vec4<output_element_t>(0);
    let col = colIn * 4;
    if(row < i32(uniforms.dim_a_outer) && col < i32(uniforms.dim_inner)) {
        var a_indices: a_indices_t;
if (uniforms.a_shape[0] != 1) {
a_indices[0]= batch_indices ;
} else {
a_indices[0]=0;
}

a_indices[1]=u32(row);
a_indices[2]=u32(colIn);
        value = get_a_by_indices(a_indices);
    }
    return value;
}

fn mm_readB(batch: i32, row: i32, colIn: i32 , batch_indices: batch_dims_indices_t) -> vec4<output_element_t> {
     var value = vec4<output_element_t>(0);
    let col = colIn * 4;
    if(row < i32(uniforms.dim_inner) && col < i32(uniforms.dim_b_outer)) {
        var b_indices: b_indices_t;

b_indices[0]=u32(row);
b_indices[1]=u32(colIn);
        value = get_b_by_indices(b_indices);
    }
    return value;
}

fn mm_write(batch: i32, row: i32, colIn: i32, valueIn: output_value_t) {
  let col = colIn * 4;
  if(row < i32(uniforms.dim_a_outer) && col < i32(uniforms.dim_b_outer)) {
    var value = valueIn;
    let coords = vec3(u32(batch), u32(row), u32(colIn));
    
    set_output_by_indices(coords, value);
  }
}

var<workgroup> mm_Asub: array<array<vec4<a_element_t>, 8>, 32>;
var<workgroup> mm_Bsub: array<array<vec4<a_element_t>, 8>, 32>;
const rowPerThread = 4;
const colPerThread = 4;
const innerElementSize = 4;
const tileInner = 32;
@compute @workgroup_size(workgroup_size_x, workgroup_size_y, workgroup_size_z)
fn main(@builtin(global_invocation_id) global_id : vec3<u32>,
        @builtin(workgroup_id) workgroup_id : vec3<u32>,
        @builtin(local_invocation_index) local_idx : u32,
        @builtin(local_invocation_id) local_id : vec3<u32>,
        @builtin(subgroup_invocation_id) sg_id : u32,
        @builtin(subgroup_size) sg_size : u32,
        @builtin(num_workgroups) num_workgroups : vec3<u32>) {
  let workgroup_idx = workgroup_id.z * num_workgroups[0] * num_workgroups[1] + workgroup_id.y * num_workgroups[0] + workgroup_id.x;
  let global_idx = workgroup_idx * (workgroup_size_x * workgroup_size_y * workgroup_size_z) + local_idx;
  let logical_workgroup_id_z = workgroup_idx / (uniforms.logical_dispatch_x * uniforms.logical_dispatch_y);
  let logical_workgroup_id_y = (workgroup_idx % (uniforms.logical_dispatch_x * uniforms.logical_dispatch_y)) / uniforms.logical_dispatch_x;
  let logical_workgroup_id_x = (workgroup_idx % (uniforms.logical_dispatch_x * uniforms.logical_dispatch_y)) % uniforms.logical_dispatch_x;
  let logical_workgroup_id = vec3u(logical_workgroup_id_x, logical_workgroup_id_y, logical_workgroup_id_z);
  const workgroupSize = vec3u(workgroup_size_x, workgroup_size_y, workgroup_size_z);
  let logical_global_id = logical_workgroup_id * workgroupSize + local_id;
  let localRow = i32(local_id.y);
  let tileRow = localRow * rowPerThread;
  let tileCol = i32(local_id.x);
  let globalRow = i32(logical_global_id.y) * rowPerThread;
  let globalCol = i32(logical_global_id.x);
  let globalRowStart = i32(logical_workgroup_id.y) * 32;
  let globalColStart = i32(logical_workgroup_id.x) * 32;
  var acc: array<vec4<a_element_t>, rowPerThread>;
  let num_tiles = (uniforms.dim_inner - 1) / tileInner + 1;
  var kStart = 0;
  let batch = i32(logical_global_id.z);
  let batchIndices = u32(batch);
  let tileRowB = localRow * 4;
  for (var t = 0; t < i32(num_tiles); t = t + 1) {
    for (var innerRow = 0; innerRow < rowPerThread; innerRow = innerRow + 1) {
      let inputRow = tileRow + innerRow;
      let inputCol = tileCol;
      mm_Asub[inputRow][inputCol] = mm_readA(batch, globalRow + innerRow, kStart / innerElementSize + inputCol, batchIndices);
    }
    for (var innerRow = 0; innerRow < 4; innerRow = innerRow + 1) {
      let inputRow = tileRowB + innerRow;
      let inputCol = tileCol;
     mm_Bsub[inputRow][inputCol] = mm_readB(batch, kStart + inputRow, globalCol, batchIndices);
    }
    kStart = kStart + tileInner;
    workgroupBarrier();
    for (var k = 0; k < tileInner / innerElementSize; k = k + 1) {
      let BCached0 = mm_Bsub[k * innerElementSize][tileCol];
      let BCached1 = mm_Bsub[k * innerElementSize + 1][tileCol];
      let BCached2 = mm_Bsub[k * innerElementSize + 2][tileCol];
      let BCached3 = mm_Bsub[k * innerElementSize + 3][tileCol];
      for (var i = 0; i < rowPerThread; i = i + 1) {
        let ACached = mm_Asub[tileRow + i][k];
        acc[i] = BCached0 * ACached.x + acc[i];
        acc[i] = BCached1 * ACached.y + acc[i];
        acc[i] = BCached2 * ACached.z + acc[i];
        acc[i] = BCached3 * ACached.w + acc[i];
      }
    }
    workgroupBarrier();
  }
  for (var innerRow = 0; innerRow < rowPerThread; innerRow = innerRow + 1) {
    mm_write(batch, globalRow + innerRow, globalCol, acc[innerRow]);
  }

}
`;

export const SOFTMAX_WGSL = `enable subgroups;
const workgroup_size_x: u32 = 64;
const workgroup_size_y: u32 = 1;
const workgroup_size_z: u32 = 1;
@group(0) @binding(0) var<storage, read> x: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read_write> result: array<vec4<f32>>;
struct Uniforms {
  packedCols: i32
};
@group(0) @binding(2) var<uniform> uniforms: Uniforms;

alias x_value_t = vec4<f32>;
alias x_indices_t = vec4<u32>;
alias x_element_t = f32;
alias result_indices_t = vec4<u32>;

var<workgroup> row_max_shared : x_value_t;
var<workgroup> row_sum_shared : x_value_t;
var<workgroup> thread_max_scalar_shared : array<x_element_t, 64>;
var<workgroup> thread_sum_scalar_shared : array<x_element_t, 64>;
fn getValue(row: i32, col: i32, row_stride: i32) -> x_value_t {
  let index = row * row_stride + col;
  return x[index];
}
fn setValue(row: i32, col: i32, row_stride: i32, value: x_value_t) {
  let index = row * row_stride + col;
  result[index] = value;
}
@compute @workgroup_size(workgroup_size_x, workgroup_size_y, workgroup_size_z)
fn main(@builtin(global_invocation_id) global_id : vec3<u32>,
        @builtin(workgroup_id) workgroup_id : vec3<u32>,
        @builtin(local_invocation_index) local_idx : u32,
        @builtin(local_invocation_id) local_id : vec3<u32>,
        @builtin(subgroup_invocation_id) sg_id : u32,
        @builtin(subgroup_size) sg_size : u32,
        @builtin(num_workgroups) num_workgroups : vec3<u32>) {
  let workgroup_idx = workgroup_id.z * num_workgroups[0] * num_workgroups[1] + workgroup_id.y * num_workgroups[0] + workgroup_id.x;
  let global_idx = workgroup_idx * (workgroup_size_x * workgroup_size_y * workgroup_size_z) + local_idx;
  let gindex = i32(global_idx);
  let lindex = i32(local_idx);
  const wg = 64;
  let row = gindex / wg;
  let cols = uniforms.packedCols;
  let row_stride : i32 = uniforms.packedCols;
var thread_max = x_element_t(-3.4028234663852886e+38f);
  var thread_sum = x_element_t(0.0);
  for (var col = lindex; col < cols; col += wg) {
    let value = getValue(row, col, row_stride);
    let value_max = x_element_t(max(max(value.x, value.y), max(value.z, value.w)));
    let new_max = max(thread_max, value_max);
    let shifted_exp = exp(value - x_value_t(new_max));
    thread_sum = thread_sum * exp(thread_max - new_max) + x_element_t((shifted_exp.x + shifted_exp.y + shifted_exp.z + shifted_exp.w));
    thread_max = new_max;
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

}
`;

export const MAT_MUL_SCALAR_WGSL = `enable subgroups;
const workgroup_size_x: u32 = 8;
const workgroup_size_y: u32 = 8;
const workgroup_size_z: u32 = 1;
@group(0) @binding(0) var<storage, read> a: array<f32>;
@group(0) @binding(1) var<storage, read> b: array<f32>;
@group(0) @binding(2) var<storage, read_write> output: array<f32>;
struct Uniforms {
  a_shape: vec4<u32>,
  a_stride: vec3<u32>,
  b_shape: vec4<u32>,
  b_stride: vec3<u32>,
  output_shape: vec3<u32>,
  output_stride: vec2<u32>,
  batch_dims_shape: vec2<u32>,
  batch_dims_stride: u32,
  dim_a_outer: u32,
  dim_b_outer: u32,
  dim_inner: u32,
  logical_dispatch_x: u32,
  logical_dispatch_y: u32,
  logical_dispatch_z: u32,
  splits_per_batch: u32
};
@group(0) @binding(3) var<uniform> uniforms: Uniforms;

alias a_value_t = f32;
alias a_indices_t = vec4<u32>;
alias a_element_t = f32;
fn i2o_a(indices : a_indices_t)->u32 {
  return indices[0] * uniforms.a_stride[0] + indices[1] * uniforms.a_stride[1] + indices[2] * uniforms.a_stride[2] + indices[3];
}
fn get_a_by_indices(indices_fnarg: a_indices_t)->a_value_t {
  return a[i2o_a(indices_fnarg)];
}
alias b_value_t = f32;
alias b_indices_t = vec4<u32>;
fn i2o_b(indices : b_indices_t)->u32 {
  return indices[0] * uniforms.b_stride[0] + indices[1] * uniforms.b_stride[1] + indices[2] * uniforms.b_stride[2] + indices[3];
}
fn get_b_by_indices(indices_fnarg: b_indices_t)->b_value_t {
  return b[i2o_b(indices_fnarg)];
}
alias output_value_t = f32;
alias output_indices_t = vec3<u32>;
alias output_element_t = f32;
fn i2o_output(indices : output_indices_t)->u32 {
  return indices[0] * uniforms.output_stride[0] + indices[1] * uniforms.output_stride[1] + indices[2];
}
fn set_output_by_indices(indices: output_indices_t, value: output_value_t) {
  output[i2o_output(indices)]=value;
}
alias batch_dims_indices_t = vec2<u32>;
fn o2i_batch_dims(offset : u32)->batch_dims_indices_t {
  var indices: batch_dims_indices_t;
  var current = offset;
  indices[0] = current / uniforms.batch_dims_stride;
  current = current % uniforms.batch_dims_stride;
  indices[1] = current;
  return indices;
}

fn mm_readA(batch: i32, row: i32, colIn: i32 , batch_indices: batch_dims_indices_t) -> output_element_t {
     var value = output_element_t(0);
    let col = colIn * 1;
    if(row < i32(uniforms.dim_a_outer) && col < i32(uniforms.dim_inner)) {
        var a_indices: a_indices_t;
if (uniforms.a_shape[0] != 1) {
a_indices[0]= batch_indices [0];
} else {
a_indices[0]=0;
}
if (uniforms.a_shape[1] != 1) {
a_indices[1]= batch_indices [1];
} else {
a_indices[1]=0;
}

a_indices[2]=u32(row);
a_indices[3]=u32(colIn);
        value = get_a_by_indices(a_indices);
    }
    return value;
}

fn mm_readB(batch: i32, row: i32, colIn: i32 , batch_indices: batch_dims_indices_t) -> output_element_t {
     var value = output_element_t(0);
    let col = colIn * 1;
    if(row < i32(uniforms.dim_inner) && col < i32(uniforms.dim_b_outer)) {
        var b_indices: b_indices_t;
if (uniforms.b_shape[0] != 1) {
b_indices[0]= batch_indices [0];
} else {
b_indices[0]=0;
}
if (uniforms.b_shape[1] != 1) {
b_indices[1]= batch_indices [1];
} else {
b_indices[1]=0;
}

b_indices[2]=u32(row);
b_indices[3]=u32(colIn);
        value = get_b_by_indices(b_indices);
    }
    return value;
}

fn mm_write(batch: i32, row: i32, colIn: i32, valueIn: output_value_t) {
  let col = colIn * 1;
  if(row < i32(uniforms.dim_a_outer) && col < i32(uniforms.dim_b_outer)) {
    var value = valueIn;
    let coords = vec3(u32(batch), u32(row), u32(colIn));
    
    set_output_by_indices(coords, value);
  }
}

var<workgroup> mm_Asub: array<array<a_element_t, 32>, 32>;
var<workgroup> mm_Bsub: array<array<a_element_t, 32>, 32>;
const rowPerThread = 4;
const colPerThread = 4;
const tileInner = 32;
@compute @workgroup_size(workgroup_size_x, workgroup_size_y, workgroup_size_z)
fn main(@builtin(global_invocation_id) global_id : vec3<u32>,
        @builtin(workgroup_id) workgroup_id : vec3<u32>,
        @builtin(local_invocation_index) local_idx : u32,
        @builtin(local_invocation_id) local_id : vec3<u32>,
        @builtin(subgroup_invocation_id) sg_id : u32,
        @builtin(subgroup_size) sg_size : u32,
        @builtin(num_workgroups) num_workgroups : vec3<u32>) {
  let workgroup_idx = workgroup_id.z * num_workgroups[0] * num_workgroups[1] + workgroup_id.y * num_workgroups[0] + workgroup_id.x;
  let global_idx = workgroup_idx * (workgroup_size_x * workgroup_size_y * workgroup_size_z) + local_idx;
  let logical_workgroup_id_z = workgroup_idx / (uniforms.logical_dispatch_x * uniforms.logical_dispatch_y);
  let logical_workgroup_id_y = (workgroup_idx % (uniforms.logical_dispatch_x * uniforms.logical_dispatch_y)) / uniforms.logical_dispatch_x;
  let logical_workgroup_id_x = (workgroup_idx % (uniforms.logical_dispatch_x * uniforms.logical_dispatch_y)) % uniforms.logical_dispatch_x;
  let logical_workgroup_id = vec3u(logical_workgroup_id_x, logical_workgroup_id_y, logical_workgroup_id_z);
  const workgroupSize = vec3u(workgroup_size_x, workgroup_size_y, workgroup_size_z);
  let logical_global_id = logical_workgroup_id * workgroupSize + local_id;
 let batch = i32(logical_global_id.z);
  let batchIndices = o2i_batch_dims(u32(batch));
 let num_tiles = (uniforms.dim_inner - 1) / tileInner + 1;
 var kStart = 0;
 var acc: array<array<a_element_t, colPerThread>, rowPerThread>;
let tileRow = i32(local_id.y) * rowPerThread;
let tileCol = i32(local_id.x) * colPerThread;
let globalRow = i32(logical_global_id.y) * rowPerThread;
let globalCol = i32(logical_global_id.x) * colPerThread;
let globalRowStart = i32(logical_workgroup_id.y) * 32;
let globalColStart = i32(logical_workgroup_id.x) * 32;
let tileRowA = i32(local_id.y) * 4;
let tileColA = i32(local_id.x) * 4;
let tileRowB = i32(local_id.y) * 4;
for (var t = 0; t < i32(num_tiles); t = t + 1) {
  for (var innerRow = 0; innerRow < i32(4); innerRow = innerRow + 1) {
    for (var innerCol = 0; innerCol < i32(4); innerCol = innerCol + 1) {
      let inputRow = tileRowA + innerRow;
      let inputCol = tileColA + innerCol;
      mm_Asub[inputRow][inputCol] = mm_readA(batch, globalRowStart + inputRow, kStart + inputCol, batchIndices);

    }
  }
  for (var innerRow = 0; innerRow < i32(4); innerRow = innerRow + 1) {
    for (var innerCol = 0; innerCol < i32(colPerThread); innerCol = innerCol + 1) {
      let inputRow = tileRowB + innerRow;
      let inputCol = tileCol + innerCol;
           mm_Bsub[inputRow][inputCol] = mm_readB(batch, kStart + inputRow, globalColStart + inputCol, batchIndices);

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
for (var innerRow = 0; innerRow < i32(rowPerThread); innerRow = innerRow + 1) {
  for (var innerCol = 0; innerCol < i32(colPerThread); innerCol = innerCol + 1) {
    mm_write(batch, globalRow + innerRow, globalCol + innerCol, acc[innerRow][innerCol]);
  }
}

}
`;
