import { TOLERANCE } from "../consts";
import {
  bindingDeclarations,
  createBindGroup,
  createComputeStep,
  precisionHeader,
  readTexture,
  stampWrites,
} from "../device";
import { compare, isHalf, randomArray, sampleIndices } from "../numeric";
import type {
  Bench,
  Binding,
  ComputeStep,
  Env,
  Pool,
  Precision,
  Tensor,
  VariantDef,
} from "../types";
import {
  dotLinearCompute,
  ORT_TILE,
  ortLinearCompute,
  scalarLinearCompute,
  tileLinearCompute,
  tileLinearFragment,
  type Epilogue,
  type LinearDims,
  type TileOptions,
} from "../wgsl/linear";
import {
  allPrecisions,
  bestPrecision,
  checkBuffer,
  stepsBench,
  workgroupTag,
  type Plan,
} from "./shared";

type Kernel =
  | "scalar"
  | "dot4"
  | "col4"
  | "tile2x4"
  | "tile4x4"
  | "tile4x8"
  | "ort";
type Layout = "packed" | "rowMajor" | "colMajor";
type FloatFormat = "rgba16float" | "rgba32float";

const TILE_SHAPE: Record<string, [number, number]> = {
  col4: [1, 1],
  tile2x4: [2, 1],
  tile4x4: [4, 1],
  tile4x8: [4, 2],
};

const KERNEL_TEXT: Record<Kernel, string> = {
  scalar: "one invocation per output element with scalar loads",
  dot4: "one invocation per output element using vec4 dot products over K",
  col4: "one invocation per vec4 of four output columns",
  tile2x4: "one invocation per 2 by 4 output tile",
  tile4x4: "one invocation per 4 by 4 output tile",
  tile4x8: "one invocation per 4 by 8 output tile",
  ort: "onnxruntime 1.31.1's packed Gemm structure with workgroup memory and barriers",
};

export const linearGroup = (dims: LinearDims): string =>
  `linear-${dims.inner}x${dims.cols}`;

const dataKey = (dims: LinearDims): string =>
  `linear:${dims.rows}x${dims.inner}x${dims.cols}`;

/** Weights scaled so outputs stay near unit size whatever K is, which keeps f16 in range. */
const rawWeights = (pool: Pool, dims: LinearDims): Float32Array =>
  pool.memo(`weights:${dataKey(dims)}`, () =>
    randomArray(
      `w:${dataKey(dims)}`,
      dims.inner * dims.cols,
      Math.sqrt(3 / dims.inner),
    ),
  );

/** [M/4][K][4]: for one vec4 of output columns, the K loop reads consecutive vec4s. */
export const packWeights = (
  rowMajor: Float32Array,
  inner: number,
  cols: number,
): Float32Array => {
  const out = new Float32Array(rowMajor.length);
  for (let k = 0; k < inner; k++) {
    for (let m = 0; m < cols; m++) {
      out[((m >> 2) * inner + k) * 4 + (m & 3)] = rowMajor[k * cols + m] ?? 0;
    }
  }
  return out;
};

const transposeWeights = (
  rowMajor: Float32Array,
  inner: number,
  cols: number,
): Float32Array => {
  const out = new Float32Array(rowMajor.length);
  for (let k = 0; k < inner; k++) {
    for (let m = 0; m < cols; m++) {
      out[m * inner + k] = rowMajor[k * cols + m] ?? 0;
    }
  }
  return out;
};

type LinearTensors = { x: Tensor; w: Tensor; b: Tensor; rowMajor: Tensor };

const linearTensors = (
  pool: Pool,
  dims: LinearDims,
  precision: Precision,
  layout: Layout,
): LinearTensors => {
  const key = dataKey(dims);
  const rowMajor = pool.tensor(`${key}:w:rowMajor`, precision, () =>
    rawWeights(pool, dims),
  );
  const arrange = layout === "packed" ? packWeights : transposeWeights;
  return {
    x: pool.tensor(`${key}:x`, precision, () =>
      randomArray(`x:${key}`, dims.rows * dims.inner, 1),
    ),
    w:
      layout === "rowMajor"
        ? rowMajor
        : pool.tensor(`${key}:w:${layout}`, precision, () =>
            arrange(rawWeights(pool, dims), dims.inner, dims.cols),
          ),
    b: pool.tensor(`${key}:b`, precision, () =>
      randomArray(`b:${key}`, dims.cols, 0.5),
    ),
    rowMajor,
  };
};

/** Float64 y = x W + b at the sampled outputs, from the values the GPU was actually given. */
const linearReference = (
  pool: Pool,
  dims: LinearDims,
  precision: Precision,
): { indices: number[]; expected: Float64Array } =>
  pool.memo(`reference:${dataKey(dims)}:${isHalf(precision)}`, () => {
    const { x, rowMajor, b } = linearTensors(pool, dims, precision, "rowMajor");
    const indices = sampleIndices(dims.rows * dims.cols);
    const expected = new Float64Array(indices.length);
    indices.forEach((index, slot) => {
      const row = Math.floor(index / dims.cols);
      const col = index % dims.cols;
      let sum = b.values[col] ?? 0;
      for (let k = 0; k < dims.inner; k++) {
        sum +=
          (x.values[row * dims.inner + k] ?? 0) *
          (rowMajor.values[k * dims.cols + col] ?? 0);
      }
      expected[slot] = sum;
    });
    return { indices, expected };
  });

const macs = (dims: LinearDims): number => dims.rows * dims.inner * dims.cols;

const storage = (
  name: string,
  type: string,
  buffer: GPUBuffer,
  writable = false,
): Binding => ({ kind: "storage", name, type, buffer, writable });

const VEC4 = "array<vec4<st>>";
const SCALAR = "array<st>";

/**
 * The barrier-free tiled linear as a reusable step, with the optional folded
 * LayerNorm and fused epilogue. The layer-norm, epilogue, convolution and
 * block-chain experiments are all built from it.
 */
export const createTileStep = (
  env: Env,
  options: {
    label: string;
    dims: LinearDims;
    precision: Precision;
    x: GPUBuffer;
    /** Packed layout. */
    w: GPUBuffer;
    b: GPUBuffer;
    y: GPUBuffer;
    fold?: { stats: GPUBuffer; colSums: GPUBuffer };
    epilogue?: Epilogue;
    residual?: { layerScale: GPUBuffer; input: GPUBuffer };
    tile?: [number, number];
    workgroup?: [number, number];
  },
): Promise<ComputeStep> => {
  const { dims, fold, residual } = options;
  const [tileRows, tileCols] = options.tile ?? [4, 1];
  const workgroup = options.workgroup ?? [8, 8];
  if (dims.rows % tileRows !== 0 || (dims.cols / 4) % tileCols !== 0) {
    throw new Error(`tile ${tileRows}x${tileCols} does not divide the output`);
  }
  const bindings: Binding[] = [
    storage("x", VEC4, options.x),
    storage("w", VEC4, options.w),
    storage("b", VEC4, options.b),
    ...(fold
      ? [
          storage("stats", "array<vec2<f32>>", fold.stats),
          storage("cs", VEC4, fold.colSums),
        ]
      : []),
    ...(residual
      ? [
          storage("ls", VEC4, residual.layerScale),
          storage("res", VEC4, residual.input),
        ]
      : []),
    storage("y", VEC4, options.y, true),
  ];
  return createComputeStep(env, {
    label: options.label,
    precision: options.precision,
    bindings,
    body: tileLinearCompute({
      ...dims,
      tileRows,
      tileCols,
      layout: "packed",
      source: "buffer",
      sink: "buffer",
      fold: fold !== undefined,
      epilogue: residual ? "residual" : (options.epilogue ?? "none"),
      workgroup,
    }),
    dispatch: [
      Math.ceil(dims.cols / 4 / tileCols / workgroup[0]),
      Math.ceil(dims.rows / tileRows / workgroup[1]),
      1,
    ],
  });
};

/** The runtime's Gemm as a reusable step, for the comparisons outside this file. */
export const createOrtStep = (
  env: Env,
  options: {
    label: string;
    dims: LinearDims;
    precision: Precision;
    x: GPUBuffer;
    /** Row-major layout, [K][M]. */
    w: GPUBuffer;
    b: GPUBuffer;
    y: GPUBuffer;
    writableInputs?: boolean;
  },
): Promise<ComputeStep> =>
  createComputeStep(env, {
    label: options.label,
    precision: options.precision,
    bindings: [
      storage("x", VEC4, options.x, options.writableInputs),
      storage("w", VEC4, options.w, options.writableInputs),
      storage("b", VEC4, options.b, options.writableInputs),
      storage("y", VEC4, options.y, true),
    ],
    body: ortLinearCompute(options.dims),
    dispatch: [
      Math.ceil(options.dims.cols / ORT_TILE),
      Math.ceil(options.dims.rows / ORT_TILE),
      1,
    ],
  });

type BufferSpec = {
  dims: LinearDims;
  kernel: Kernel;
  precision: Precision;
  workgroup?: [number, number];
  layout?: Layout;
  writableInputs?: boolean;
  quick: boolean;
  /** The one factor this variant changes relative to its neighbours. */
  isolates: string;
};

const defaultLayout = (kernel: Kernel): Layout => {
  if (kernel === "scalar" || kernel === "ort") return "rowMajor";
  return kernel === "dot4" ? "colMajor" : "packed";
};

const bufferVariant = (spec: BufferSpec): VariantDef => {
  const { dims, kernel, precision } = spec;
  const workgroup = spec.workgroup ?? [8, 8];
  const layout = spec.layout ?? defaultLayout(kernel);
  const writable = spec.writableInputs ?? false;
  const group = linearGroup(dims);
  const suffixes = [
    writable ? "/rw-inputs" : "",
    layout === defaultLayout(kernel)
      ? ""
      : layout === "rowMajor"
        ? "/strided"
        : "/sequential",
  ].join("");
  return {
    id: `${group}/${kernel}/${precision}/${workgroupTag(workgroup)}${suffixes}`,
    group,
    description: `Linear ${dims.rows}x${dims.inner} times ${dims.inner}x${dims.cols} plus bias, ${KERNEL_TEXT[kernel]}.`,
    params: {
      kernel,
      precision,
      workgroupX: workgroup[0],
      workgroupY: workgroup[1],
      inputs: writable ? "read_write" : "read",
      weights: layout,
      isolates: spec.isolates,
      ...dims,
    },
    quick: spec.quick,
    build: async (env) => {
      const { pool } = env;
      const { x, w, b } = linearTensors(pool, dims, precision, layout);
      const y = pool.scratch(
        `y:${dataKey(dims)}`,
        dims.rows * dims.cols,
        precision,
      );
      const label = `${group}/${kernel}`;
      let step: ComputeStep;
      if (kernel === "ort") {
        step = await createOrtStep(env, {
          label,
          dims,
          precision,
          x: x.buffer,
          w: w.buffer,
          b: b.buffer,
          y,
          writableInputs: writable,
        });
      } else if (kernel === "scalar" || kernel === "dot4") {
        const packedLoads = kernel === "dot4";
        step = await createComputeStep(env, {
          label,
          precision,
          bindings: [
            storage("x", packedLoads ? VEC4 : SCALAR, x.buffer, writable),
            storage("w", packedLoads ? VEC4 : SCALAR, w.buffer, writable),
            storage("b", SCALAR, b.buffer, writable),
            storage("y", SCALAR, y, true),
          ],
          body: packedLoads
            ? dotLinearCompute(dims, workgroup)
            : scalarLinearCompute(
                dims,
                layout === "colMajor" ? "colMajor" : "rowMajor",
                workgroup,
              ),
          dispatch: [
            Math.ceil(dims.cols / workgroup[0]),
            Math.ceil(dims.rows / workgroup[1]),
            1,
          ],
        });
      } else {
        const [tileRows, tileCols] = TILE_SHAPE[kernel] ?? [4, 1];
        step = await createComputeStep(env, {
          label,
          precision,
          bindings: [
            storage("x", VEC4, x.buffer, writable),
            storage("w", VEC4, w.buffer, writable),
            storage("b", VEC4, b.buffer, writable),
            storage("y", VEC4, y, true),
          ],
          body: tileLinearCompute({
            ...dims,
            tileRows,
            tileCols,
            layout: layout === "rowMajor" ? "rowMajor" : "packed",
            source: "buffer",
            sink: "buffer",
            fold: false,
            epilogue: "none",
            workgroup,
          }),
          dispatch: [
            Math.ceil(dims.cols / 4 / tileCols / workgroup[0]),
            Math.ceil(dims.rows / tileRows / workgroup[1]),
            1,
          ],
        });
      }
      const reference = linearReference(pool, dims, precision);
      return stepsBench(env, {
        steps: [step],
        check: () =>
          checkBuffer(env, y, precision, reference.indices, reference.expected),
        macs: macs(dims),
      });
    },
  };
};

type TextureSpec = {
  dims: LinearDims;
  stage: "compute" | "fragment";
  format: FloatFormat;
  source: "buffer" | "texture";
  quick: boolean;
  isolates: string;
};

/**
 * Texture-backed forms of the col4 kernel: a compute shader storing to a
 * storage texture, or a fragment shader rasterizing one full-target triangle.
 * Texture values are always vec4<f32> in the shader, so the 16-bit formats run
 * without the shader-f16 feature.
 */
const textureVariant = (plan: Plan, spec: TextureSpec): VariantDef => {
  const { dims, stage, format, source } = spec;
  const group = linearGroup(dims);
  const halfSink = format === "rgba16float";
  // Buffer inputs match the sink's width where the device can declare f16 storage.
  const precision: Precision =
    source === "buffer" && halfSink && plan.shaderF16 ? "f16-store" : "f32";
  const inputPrecision: Precision =
    source === "texture" ? (halfSink ? "f16-store" : "f32") : precision;
  const kind = stage === "compute" ? "col4-texture-out" : "fragment";
  const sourceTag = source === "texture" ? "textures-in" : "buffers-in";
  const cols4 = dims.cols / 4;
  return {
    id: `${group}/${kind}/${format}/${sourceTag}${stage === "compute" ? "/wg8x8" : ""}`,
    group,
    description:
      stage === "compute"
        ? `Linear ${dims.inner} to ${dims.cols} as a compute shader storing vec4s into an ${format} storage texture, reading ${source}s.`
        : `Linear ${dims.inner} to ${dims.cols} as a fragment shader over one triangle writing an ${format} target, reading ${source}s.`,
    params: {
      kernel: kind,
      format,
      inputs: source,
      precision,
      isolates: spec.isolates,
      ...dims,
    },
    quick: spec.quick,
    build: async (env) => {
      const { pool, device } = env;
      const tensors = linearTensors(pool, dims, inputPrecision, "packed");
      const sampled = (
        name: string,
        width: number,
        height: number,
        tensor: Tensor,
      ): Binding => ({
        kind: "texture",
        name,
        texture: pool.texture(
          `${dataKey(dims)}:${name}`,
          format,
          width,
          height,
          GPUTextureUsage.TEXTURE_BINDING,
          tensor.values,
        ),
      });
      const inputs: Binding[] =
        source === "texture"
          ? [
              sampled("x", dims.inner / 4, dims.rows, tensors.x),
              sampled("w", dims.inner, cols4, tensors.w),
              sampled("b", cols4, 1, tensors.b),
            ]
          : [
              storage("x", VEC4, tensors.x.buffer),
              storage("w", VEC4, tensors.w.buffer),
              storage("b", VEC4, tensors.b.buffer),
            ];
      const target = pool.texture(
        `${dataKey(dims)}:target:${stage}`,
        format,
        cols4,
        dims.rows,
        stage === "compute"
          ? GPUTextureUsage.STORAGE_BINDING
          : GPUTextureUsage.RENDER_ATTACHMENT,
      );
      const tile: TileOptions = {
        ...dims,
        tileRows: 1,
        tileCols: 1,
        layout: "packed",
        source,
        sink: stage === "compute" ? "storageTexture" : "fragment",
        fold: false,
        epilogue: "none",
        workgroup: [8, 8],
      };
      const reference = linearReference(pool, dims, inputPrecision);
      const check = async () => {
        const actual = await readTexture(env, target);
        return compare(
          reference.indices.map((index) => actual[index] ?? NaN),
          reference.expected,
          TOLERANCE[halfSink ? "f16-store" : "f32"],
        );
      };

      if (stage === "compute") {
        const step = await createComputeStep(env, {
          label: `${group}/${kind}`,
          precision,
          bindings: [
            ...inputs,
            { kind: "storageTexture", name: "y", texture: target },
          ],
          body: tileLinearCompute(tile),
          dispatch: [Math.ceil(cols4 / 8), Math.ceil(dims.rows / 8), 1],
        });
        return stepsBench(env, { steps: [step], check, macs: macs(dims) });
      }

      const { layout, group: bindGroup } = createBindGroup(
        device,
        inputs,
        GPUShaderStage.FRAGMENT,
      );
      const module = device.createShaderModule({
        label: `${group}/${kind}`,
        code: [
          precisionHeader(precision),
          bindingDeclarations(inputs),
          tileLinearFragment(tile),
        ].join("\n"),
      });
      const pipeline = await device.createRenderPipelineAsync({
        label: `${group}/${kind}`,
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: "vs" },
        fragment: { module, entryPoint: "fs", targets: [{ format }] },
        primitive: { topology: "triangle-list" },
      });
      const view = target.createView();
      const encode: Bench["encode"] = (encoder, reps, stamps) => {
        for (let rep = 0; rep < reps; rep++) {
          // Clear, not load: a tile-based GPU would otherwise read the target back first.
          const pass = encoder.beginRenderPass({
            colorAttachments: [{ view, loadOp: "clear", storeOp: "store" }],
            timestampWrites: stampWrites(stamps, rep === 0, rep === reps - 1),
          });
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, bindGroup);
          pass.draw(3);
          pass.end();
        }
      };
      return {
        encode,
        verify: async () => {
          const encoder = device.createCommandEncoder();
          encode(encoder, 1, null);
          device.queue.submit([encoder.finish()]);
          return check();
        },
        macs: macs(dims),
      };
    },
  };
};

const SWEEP_QUICK: [number, number][] = [
  [1, 1],
  [2, 2],
  [4, 4],
  [16, 4],
  [64, 1],
];
const SWEEP_FULL: [number, number][] = [
  [4, 1],
  [32, 1],
  [16, 16],
];
const SWEEP_COL4: [number, number][] = [
  [1, 1],
  [4, 4],
  [64, 1],
  [16, 16],
];

/**
 * Not a cross product. The centre is tile4x4, workgroup 8x8, the device's best
 * precision, packed weights and read-only inputs; every other variant moves
 * one factor away from it and says which in `params.isolates`.
 */
export const linearVariants = (plan: Plan): VariantDef[] => {
  const { tokens: rows, width, hidden } = plan.shapes;
  const square: LinearDims = { rows, inner: width, cols: width };
  const qkv: LinearDims = { rows, inner: width, cols: width * 3 };
  const expand: LinearDims = { rows, inner: width, cols: hidden };
  const reduce: LinearDims = { rows, inner: hidden, cols: width };
  const best = bestPrecision(plan);
  const others = allPrecisions(plan).filter((p) => p !== best);
  const out: VariantDef[] = [];
  const add = (spec: BufferSpec): void => {
    out.push(bufferVariant(spec));
  };

  // Kernel formulation at each shape. The runtime's own structure sits next to
  // the barrier-free tile in quick mode at the three shapes the model uses most.
  const kernels: Kernel[] = ["dot4", "col4", "tile2x4", "tile4x4", "ort"];
  for (const dims of [square, qkv, expand, reduce]) {
    for (const kernel of kernels) {
      const headline = kernel === "tile4x4" || kernel === "ort";
      add({
        dims,
        kernel,
        precision: best,
        quick: dims === square || (headline && dims !== qkv),
        isolates: "kernel formulation",
      });
    }
  }
  add({
    dims: square,
    kernel: "scalar",
    precision: best,
    quick: true,
    isolates: "kernel formulation (naive baseline)",
  });
  add({
    dims: expand,
    kernel: "scalar",
    precision: best,
    quick: false,
    isolates: "kernel formulation (naive baseline)",
  });
  add({
    dims: square,
    kernel: "scalar",
    precision: best,
    layout: "colMajor",
    quick: false,
    isolates: "weight layout: sequential inner loop for the scalar kernel",
  });

  // Precision. The runtime accumulates in f16 on the shipping fp16 model, so
  // its full-f16 form is the true baseline and stays in quick mode.
  for (const dims of [square, expand]) {
    for (const precision of others) {
      const isolates = "precision";
      add({ dims, kernel: "tile4x4", precision, quick: true, isolates });
      add({
        dims,
        kernel: "ort",
        precision,
        quick: precision === "f16",
        isolates,
      });
      add({ dims, kernel: "col4", precision, quick: false, isolates });
    }
  }
  if (plan.shaderF16) {
    add({
      dims: reduce,
      kernel: "ort",
      precision: "f16",
      quick: true,
      isolates: "precision",
    });
  }

  // Workgroup size, down to one invocation per group.
  for (const workgroup of [...SWEEP_QUICK, ...SWEEP_FULL]) {
    add({
      dims: square,
      kernel: "tile4x4",
      precision: best,
      workgroup,
      quick: SWEEP_QUICK.includes(workgroup),
      isolates: "workgroup size",
    });
  }
  for (const workgroup of SWEEP_COL4) {
    add({
      dims: square,
      kernel: "col4",
      precision: best,
      workgroup,
      quick: false,
      isolates: "workgroup size",
    });
  }
  for (const workgroup of [SWEEP_QUICK[1], SWEEP_QUICK[2]]) {
    if (workgroup) {
      add({
        dims: expand,
        kernel: "tile4x4",
        precision: best,
        workgroup,
        quick: false,
        isolates: "workgroup size",
      });
    }
  }

  // Input bindings declared read_write, which some PowerVR drivers handle worse.
  add({
    dims: square,
    kernel: "tile4x4",
    precision: best,
    writableInputs: true,
    quick: true,
    isolates: "input binding access",
  });
  add({
    dims: square,
    kernel: "col4",
    precision: best,
    writableInputs: true,
    quick: false,
    isolates: "input binding access",
  });
  add({
    dims: expand,
    kernel: "tile4x4",
    precision: best,
    writableInputs: true,
    quick: false,
    isolates: "input binding access",
  });

  // Weight layout: the inner loop striding by M instead of reading in order.
  add({
    dims: square,
    kernel: "tile4x4",
    precision: best,
    layout: "rowMajor",
    quick: true,
    isolates: "weight layout",
  });
  add({
    dims: square,
    kernel: "col4",
    precision: best,
    layout: "rowMajor",
    quick: false,
    isolates: "weight layout",
  });
  add({
    dims: expand,
    kernel: "tile4x4",
    precision: best,
    layout: "rowMajor",
    quick: false,
    isolates: "weight layout",
  });

  // A wider register tile.
  add({
    dims: square,
    kernel: "tile4x8",
    precision: best,
    quick: false,
    isolates: "tile size",
  });
  add({
    dims: expand,
    kernel: "tile4x8",
    precision: best,
    quick: false,
    isolates: "tile size",
  });

  // Where the output goes and which pipeline stage does the arithmetic.
  const texture = (spec: TextureSpec): void => {
    out.push(textureVariant(plan, spec));
  };
  const sinks: [FloatFormat, "buffer" | "texture"][] = [
    ["rgba16float", "texture"],
    ["rgba16float", "buffer"],
    ["rgba32float", "texture"],
    ["rgba32float", "buffer"],
  ];
  for (const dims of [square, expand]) {
    for (const [format, source] of sinks) {
      const half = format === "rgba16float";
      texture({
        dims,
        stage: "compute",
        format,
        source,
        quick: dims === square && half,
        isolates: "output to a storage texture instead of a storage buffer",
      });
      texture({
        dims,
        stage: "fragment",
        format,
        source,
        quick:
          (half && source === "texture") ||
          (dims === square && (half || source === "texture")),
        isolates: "rasterizer instead of compute",
      });
    }
  }

  const seen = new Set<string>();
  return out.filter((variant) => {
    if (seen.has(variant.id)) return false;
    seen.add(variant.id);
    return true;
  });
};

export { dataKey as linearDataKey, linearTensors, linearReference };
