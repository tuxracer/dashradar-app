export type WeightLayout = "packed" | "rowMajor";
export type LinearSource = "buffer" | "texture";
export type LinearSink = "buffer" | "storageTexture" | "fragment";
export type Epilogue = "none" | "gelu" | "residual";

export type LinearDims = { rows: number; inner: number; cols: number };

export type TileOptions = LinearDims & {
  /** Output rows and vec4 output columns one invocation produces. */
  tileRows: number;
  tileCols: number;
  layout: WeightLayout;
  source: LinearSource;
  sink: LinearSink;
  /** Applies LayerNorm from a stats buffer in the epilogue; the weights must be pre-folded. */
  fold: boolean;
  epilogue: Epilogue;
  workgroup: [number, number];
};

const dimConstants = ({ rows, inner, cols }: LinearDims): string => `
const N = ${rows}u;
const K = ${inner}u;
const K4 = ${inner / 4}u;
const M = ${cols}u;
const M4 = ${cols / 4}u;`;

/**
 * Exact GELU with erf from Abramowitz and Stegun 7.1.26, whose absolute error
 * is at most 1.5e-7. Always evaluated in f32, since the polynomial cancels
 * badly in f16.
 */
export const GELU_WGSL = `
fn gelu(x: vec4<f32>) -> vec4<f32> {
  let z = abs(x) * 0.70710678;
  let t = 1.0 / (1.0 + 0.3275911 * z);
  let poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  let e = 1.0 - poly * exp(-z * z);
  return 0.5 * x * (1.0 + sign(x) * e);
}`;

const range = (count: number): number[] =>
  Array.from({ length: count }, (_, index) => index);

/**
 * The loop shared by the compute and fragment forms. It expects `r0` and `c0`
 * (first row, first vec4 column) in scope and leaves the finished value of
 * tile cell (r, c) in `v_r_c`. Accumulators are separate variables, not an
 * array, so no driver has to prove an array can live in registers.
 */
const tileLoop = (options: TileOptions): string => {
  const { tileRows, tileCols, layout, source, fold, epilogue } = options;
  const fromTexture = source === "texture";
  const loadX = (r: number): string =>
    fromTexture
      ? `textureLoad(x, vec2<u32>(k4, r0 + ${r}u), 0)`
      : `vec4<at>(x[(r0 + ${r}u) * K4 + k4])`;
  const loadW = (c: number, j: number): string => {
    if (fromTexture) {
      return `textureLoad(w, vec2<u32>(k4 * 4u + ${j}u, c0 + ${c}u), 0)`;
    }
    return layout === "packed"
      ? `vec4<at>(w[(c0 + ${c}u) * K + k4 * 4u + ${j}u])`
      : `vec4<at>(w[(k4 * 4u + ${j}u) * M4 + c0 + ${c}u])`;
  };
  const loadB = (c: number): string =>
    fromTexture
      ? `textureLoad(b, vec2<u32>(c0 + ${c}u, 0u), 0)`
      : `vec4<at>(b[c0 + ${c}u])`;
  const cells = range(tileRows).flatMap((r) =>
    range(tileCols).map((c) => ({ r, c })),
  );

  const finish = ({ r, c }: { r: number; c: number }): string => {
    const acc = `acc_${r}_${c}`;
    let value = fold
      ? `(${acc} - vec4<at>(cs[c0 + ${c}u]) * mu_${r}) * s_${r} + ${loadB(c)}`
      : `${acc} + ${loadB(c)}`;
    if (epilogue === "gelu") value = `vec4<at>(gelu(vec4<f32>(${value})))`;
    if (epilogue === "residual") {
      value = `(${value}) * vec4<at>(ls[c0 + ${c}u]) + vec4<at>(res[(r0 + ${r}u) * M4 + c0 + ${c}u])`;
    }
    return `  let v_${r}_${c} = ${value};`;
  };

  return [
    ...cells.map(({ r, c }) => `  var acc_${r}_${c} = vec4<at>(0.0);`),
    "  for (var k4 = 0u; k4 < K4; k4++) {",
    ...range(tileRows).map((r) => `    let x_${r} = ${loadX(r)};`),
    ...range(tileCols).flatMap((c) =>
      range(4).map((j) => `    let w_${c}_${j} = ${loadW(c, j)};`),
    ),
    ...cells.map(
      ({ r, c }) =>
        `    acc_${r}_${c} += x_${r}.x * w_${c}_0 + x_${r}.y * w_${c}_1 + x_${r}.z * w_${c}_2 + x_${r}.w * w_${c}_3;`,
    ),
    "  }",
    ...(fold
      ? range(tileRows).flatMap((r) => [
          `  let mu_${r} = at(stats[r0 + ${r}u].x);`,
          `  let s_${r} = at(stats[r0 + ${r}u].y);`,
        ])
      : []),
    ...cells.map(finish),
  ].join("\n");
};

/**
 * One invocation computes a `tileRows` by `4 * tileCols` block of outputs, so
 * each loaded x vec4 feeds `4 * tileCols` output columns and each loaded
 * weight vec4 feeds `tileRows` rows. No shared memory, no barriers.
 */
export const tileLinearCompute = (options: TileOptions): string => {
  const { tileRows, tileCols, sink, workgroup } = options;
  const stores = range(tileRows).flatMap((r) =>
    range(tileCols).map((c) =>
      sink === "storageTexture"
        ? `  textureStore(y, vec2<u32>(c0 + ${c}u, r0 + ${r}u), vec4<f32>(v_${r}_${c}));`
        : `  y[(r0 + ${r}u) * M4 + c0 + ${c}u] = vec4<st>(v_${r}_${c});`,
    ),
  );
  return `${dimConstants(options)}
${options.epilogue === "gelu" ? GELU_WGSL : ""}
@compute @workgroup_size(${workgroup[0]}, ${workgroup[1]})
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let c0 = gid.x * ${tileCols}u;
  let r0 = gid.y * ${tileRows}u;
  if (c0 >= M4 || r0 >= N) { return; }
${tileLoop(options)}
${stores.join("\n")}
}`;
};

/** The same loop per pixel of an `M / 4` by `N` colour target, one vec4 of outputs each. */
export const tileLinearFragment = (options: TileOptions): string => `
${dimConstants(options)}
@vertex
fn vs(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  let corner = vec2<f32>(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4<f32>(corner * 2.0 - 1.0, 0.0, 1.0);
}
@fragment
fn fs(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let c0 = u32(position.x);
  let r0 = u32(position.y);
${tileLoop(options)}
  return vec4<f32>(v_0_0);
}`;

/** One invocation per output element, scalar loads. `rowMajor` reads the weights strided by M. */
export const scalarLinearCompute = (
  dims: LinearDims,
  layout: "rowMajor" | "colMajor",
  workgroup: [number, number],
): string => `${dimConstants(dims)}
@compute @workgroup_size(${workgroup[0]}, ${workgroup[1]})
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let col = gid.x;
  let row = gid.y;
  if (col >= M || row >= N) { return; }
  var acc: at = 0.0;
  for (var k = 0u; k < K; k++) {
    acc += at(x[row * K + k]) * at(w[${layout === "rowMajor" ? "k * M + col" : "col * K + k"}]);
  }
  y[row * M + col] = st(acc + at(b[col]));
}`;

/** One invocation per output element, but the K loop is a dot product of vec4 loads. */
export const dotLinearCompute = (
  dims: LinearDims,
  workgroup: [number, number],
): string => `${dimConstants(dims)}
@compute @workgroup_size(${workgroup[0]}, ${workgroup[1]})
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let col = gid.x;
  let row = gid.y;
  if (col >= M || row >= N) { return; }
  var acc: at = 0.0;
  for (var k4 = 0u; k4 < K4; k4++) {
    acc += dot(vec4<at>(x[row * K4 + k4]), vec4<at>(w[col * K4 + k4]));
  }
  y[row * M + col] = st(acc + at(b[col]));
}`;

export const ORT_TILE = 32;

/**
 * The structure of onnxruntime 1.31.1's generic packed Gemm
 * (`MakeMatMulPackedVec4Source` in gemm_utils.cc, no transposes): 8x8
 * workgroups, each thread owning 4 rows by one vec4 of columns, both operands
 * staged through workgroup memory 32 inner elements at a time with two
 * barriers per stage. Statement order and names follow the original; the one
 * departure is that dimensions are constants where the runtime uses uniforms.
 */
export const ortLinearCompute = (dims: LinearDims): string => `
const dim_a_outer = ${dims.rows};
const dim_inner = ${dims.inner};
const dim_b_outer = ${dims.cols};
var<workgroup> mm_Asub: array<array<vec4<at>, 8>, ${ORT_TILE}>;
var<workgroup> mm_Bsub: array<array<vec4<at>, 8>, ${ORT_TILE}>;
const rowPerThread = 4;
const colPerThread = 4;
const innerElementSize = 4;
const tileInner = ${ORT_TILE};

fn mm_readA(row: i32, colIn: i32) -> vec4<at> {
  var value = vec4<at>(0.0);
  let col = colIn * 4;
  if (row < dim_a_outer && col < dim_inner) {
    value = vec4<at>(x[row * (dim_inner / 4) + colIn]);
  }
  return value;
}

fn mm_readB(row: i32, colIn: i32) -> vec4<at> {
  var value = vec4<at>(0.0);
  let col = colIn * 4;
  if (row < dim_inner && col < dim_b_outer) {
    value = vec4<at>(w[row * (dim_b_outer / 4) + colIn]);
  }
  return value;
}

fn mm_write(row: i32, colIn: i32, valueIn: vec4<at>) {
  let col = colIn * 4;
  if (row < dim_a_outer && col < dim_b_outer) {
    var value = valueIn;
    value += vec4<at>(b[colIn]);
    y[row * (dim_b_outer / 4) + colIn] = vec4<st>(value);
  }
}

@compute @workgroup_size(8, 8, 1)
fn main(
  @builtin(local_invocation_id) local_id: vec3<u32>,
  @builtin(global_invocation_id) global_id: vec3<u32>,
) {
  let localRow = i32(local_id.y);
  let tileRow = localRow * rowPerThread;
  let tileCol = i32(local_id.x);
  let globalRow = i32(global_id.y) * rowPerThread;
  let globalCol = i32(global_id.x);
  var acc: array<vec4<at>, rowPerThread>;
  let num_tiles = (dim_inner - 1) / tileInner + 1;
  var kStart = 0;
  let tileRowB = localRow * 4;
  for (var t = 0; t < num_tiles; t = t + 1) {
    for (var innerRow = 0; innerRow < rowPerThread; innerRow = innerRow + 1) {
      let inputRow = tileRow + innerRow;
      let inputCol = tileCol;
      mm_Asub[inputRow][inputCol] = mm_readA(globalRow + innerRow, kStart / innerElementSize + inputCol);
    }
    for (var innerRow = 0; innerRow < 4; innerRow = innerRow + 1) {
      let inputRow = tileRowB + innerRow;
      let inputCol = tileCol;
      mm_Bsub[inputRow][inputCol] = mm_readB(kStart + inputRow, globalCol);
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
    mm_write(globalRow + innerRow, globalCol, acc[innerRow]);
  }
}`;

/** Elementwise passes the fused epilogues are compared against. Both run in place on `y`. */
export const geluPass = (count4: number): string => `
${GELU_WGSL}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= ${count4}u) { return; }
  y[gid.x] = vec4<st>(gelu(vec4<f32>(y[gid.x])));
}`;

export const residualPass = (rows: number, cols4: number): string => `
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= ${cols4}u || gid.y >= ${rows}u) { return; }
  let index = gid.y * ${cols4}u + gid.x;
  y[index] = vec4<st>(vec4<at>(y[index]) * vec4<at>(ls[gid.x]) + vec4<at>(res[index]));
}`;
