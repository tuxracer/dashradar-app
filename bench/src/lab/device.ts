import {
  BATCH_TARGET_MS,
  BATCH_TARGET_QUICK_MS,
  MAX_REPS,
  MAX_REPS_QUICK,
  SLOW_RUN_MS,
  TIMED_BATCHES,
} from "./consts";
import {
  bytesPerElement,
  decodeBytes,
  encodeHalf,
  decodeHalf,
  isHalf,
} from "./numeric";
import type {
  Bench,
  Binding,
  ComputeStep,
  Env,
  Pool,
  Precision,
  Shapes,
  Timing,
} from "./types";

const TIMESTAMP_BYTES = 16;
const TEXTURE_ROW_ALIGNMENT = 256;
const NANOSECONDS_PER_MS = 1e6;

/** WGSL preamble that lets one shader source serve all three precisions. */
export const precisionHeader = (precision: Precision): string => {
  if (precision === "f32") return "alias st = f32;\nalias at = f32;\n";
  const accumulator = precision === "f16" ? "f16" : "f32";
  return `enable f16;\nalias st = f16;\nalias at = ${accumulator};\n`;
};

const bindingDeclaration = (binding: Binding, index: number): string => {
  const slot = `@group(0) @binding(${index})`;
  if (binding.kind === "storage") {
    const access = binding.writable ? "read_write" : "read";
    return `${slot} var<storage, ${access}> ${binding.name}: ${binding.type};`;
  }
  if (binding.kind === "texture") {
    return `${slot} var ${binding.name}: texture_2d<f32>;`;
  }
  return `${slot} var ${binding.name}: texture_storage_2d<${binding.texture.format}, write>;`;
};

export const bindingDeclarations = (bindings: Binding[]): string =>
  bindings.map(bindingDeclaration).join("\n");

/**
 * Explicit rather than `layout: "auto"`: rgba32float is only bindable as
 * `unfilterable-float` without the `float32-filterable` feature, and auto
 * layouts drop bindings a shader variant happens not to use.
 */
export const createBindGroup = (
  device: GPUDevice,
  bindings: Binding[],
  visibility: GPUShaderStageFlags,
): { layout: GPUBindGroupLayout; group: GPUBindGroup } => {
  const layout = device.createBindGroupLayout({
    entries: bindings.map((binding, index): GPUBindGroupLayoutEntry => {
      if (binding.kind === "storage") {
        return {
          binding: index,
          visibility,
          buffer: { type: binding.writable ? "storage" : "read-only-storage" },
        };
      }
      if (binding.kind === "texture") {
        return {
          binding: index,
          visibility,
          texture: { sampleType: "unfilterable-float" },
        };
      }
      return {
        binding: index,
        visibility,
        storageTexture: {
          access: "write-only",
          format: binding.texture.format,
        },
      };
    }),
  });
  const group = device.createBindGroup({
    layout,
    entries: bindings.map((binding, index) => ({
      binding: index,
      resource:
        binding.kind === "storage"
          ? { buffer: binding.buffer }
          : binding.texture.createView(),
    })),
  });
  return { layout, group };
};

export const createComputeStep = async (
  env: Env,
  options: {
    label: string;
    /** Header aliases; shaders that never mention `st` or `at` pass "f32". */
    precision: Precision;
    bindings: Binding[];
    body: string;
    dispatch: [number, number, number];
  },
): Promise<ComputeStep> => {
  const { device } = env;
  const code = [
    precisionHeader(options.precision),
    bindingDeclarations(options.bindings),
    options.body,
  ].join("\n");
  const { layout, group } = createBindGroup(
    device,
    options.bindings,
    GPUShaderStage.COMPUTE,
  );
  const pipeline = await device.createComputePipelineAsync({
    label: options.label,
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    compute: {
      module: device.createShaderModule({ label: options.label, code }),
      entryPoint: "main",
    },
  });
  return { pipeline, bindGroup: group, dispatch: options.dispatch };
};

export const stampWrites = (
  stamps: GPUQuerySet | null,
  first: boolean,
  last: boolean,
): GPUComputePassTimestampWrites | undefined => {
  if (!stamps || (!first && !last)) return undefined;
  return {
    querySet: stamps,
    ...(first ? { beginningOfPassWriteIndex: 0 } : {}),
    ...(last ? { endOfPassWriteIndex: 1 } : {}),
  };
};

/** Every run in one compute pass, so pass setup is paid once per batch and not per run. */
export const encodeSteps = (steps: ComputeStep[]): Bench["encode"] => {
  return (encoder, reps, stamps) => {
    const pass = encoder.beginComputePass({
      timestampWrites: stampWrites(stamps, true, true),
    });
    for (let rep = 0; rep < reps; rep++) {
      for (const step of steps) {
        pass.setPipeline(step.pipeline);
        pass.setBindGroup(0, step.bindGroup);
        pass.dispatchWorkgroups(...step.dispatch);
      }
    }
    pass.end();
  };
};

/** Submits without waiting; a readback or timed batch that follows waits for it. */
export const runSteps = (env: Env, steps: ComputeStep[]): void => {
  const encoder = env.device.createCommandEncoder();
  encodeSteps(steps)(encoder, 1, null);
  env.device.queue.submit([encoder.finish()]);
};

/** Reads byte ranges of one buffer through a single staging buffer and a single map. */
export const readRanges = async (
  env: Env,
  buffer: GPUBuffer,
  ranges: { offset: number; size: number }[],
): Promise<ArrayBuffer[]> => {
  const total = ranges.reduce((sum, range) => sum + range.size, 0);
  const staging = env.device.createBuffer({
    size: Math.max(4, total),
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const encoder = env.device.createCommandEncoder();
  let cursor = 0;
  for (const range of ranges) {
    encoder.copyBufferToBuffer(
      buffer,
      range.offset,
      staging,
      cursor,
      range.size,
    );
    cursor += range.size;
  }
  env.device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const mapped = staging.getMappedRange();
  const out: ArrayBuffer[] = [];
  cursor = 0;
  for (const range of ranges) {
    out.push(mapped.slice(cursor, cursor + range.size));
    cursor += range.size;
  }
  staging.unmap();
  staging.destroy();
  return out;
};

export const readBuffer = async (
  env: Env,
  buffer: GPUBuffer,
  precision: Precision,
): Promise<Float32Array> => {
  const [bytes] = await readRanges(env, buffer, [
    { offset: 0, size: buffer.size },
  ]);
  return decodeBytes(bytes ?? new ArrayBuffer(0), precision);
};

/** Reads an RGBA float texture into row-major floats, four per texel. */
export const readTexture = async (
  env: Env,
  texture: GPUTexture,
): Promise<Float32Array> => {
  const half = texture.format === "rgba16float";
  const texelBytes = half ? 8 : 16;
  const rowBytes = texture.width * texelBytes;
  const bytesPerRow =
    Math.ceil(rowBytes / TEXTURE_ROW_ALIGNMENT) * TEXTURE_ROW_ALIGNMENT;
  const staging = env.device.createBuffer({
    size: bytesPerRow * texture.height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const encoder = env.device.createCommandEncoder();
  encoder.copyTextureToBuffer(
    { texture },
    { buffer: staging, bytesPerRow, rowsPerImage: texture.height },
    { width: texture.width, height: texture.height },
  );
  env.device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const mapped = staging.getMappedRange();
  const floatsPerRow = texture.width * 4;
  const out = new Float32Array(floatsPerRow * texture.height);
  for (let row = 0; row < texture.height; row++) {
    const start = row * bytesPerRow;
    const rowValues = half
      ? decodeHalf(new Uint16Array(mapped, start, floatsPerRow))
      : new Float32Array(mapped, start, floatsPerRow);
    out.set(rowValues, row * floatsPerRow);
  }
  staging.unmap();
  staging.destroy();
  return out;
};

/**
 * One timed batch. The completion signal is a 16-byte map: with timestamps it
 * carries the two resolved counters, without them a copy of a dummy buffer
 * encoded after the work, which the queue cannot hand back early.
 */
export const timeBatch = async (
  env: Env,
  encode: Bench["encode"],
  reps: number,
): Promise<Timing> => {
  const { device, querySet, readback } = env;
  const encoder = device.createCommandEncoder();
  encode(encoder, reps, querySet);
  if (querySet) {
    encoder.resolveQuerySet(querySet, 0, 2, env.resolveBuffer, 0);
    encoder.copyBufferToBuffer(
      env.resolveBuffer,
      0,
      readback,
      0,
      TIMESTAMP_BYTES,
    );
  } else {
    encoder.copyBufferToBuffer(env.sentinel, 0, readback, 0, TIMESTAMP_BYTES);
  }
  const commands = encoder.finish();
  const start = performance.now();
  device.queue.submit([commands]);
  await readback.mapAsync(GPUMapMode.READ);
  const wallMs = (performance.now() - start) / reps;
  let gpuMs: number | undefined;
  if (querySet) {
    const stamps = new BigUint64Array(readback.getMappedRange().slice(0));
    const elapsed = Number((stamps[1] ?? 0n) - (stamps[0] ?? 0n));
    // Browsers may quantize or zero the counters; a non-positive span is no reading.
    if (elapsed > 0) gpuMs = elapsed / NANOSECONDS_PER_MS / reps;
  }
  readback.unmap();
  return { wallMs, gpuMs };
};

const median = (values: number[]): number | undefined => {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/** Calibrates a batch size from one run, then keeps the median of the timed batches. */
export const timeBench = async (env: Env, bench: Bench): Promise<Timing> => {
  if (bench.measure) return bench.measure();
  const calibration = await timeBatch(env, bench.encode, 1);
  const target = env.quick ? BATCH_TARGET_QUICK_MS : BATCH_TARGET_MS;
  const cap = env.quick ? MAX_REPS_QUICK : MAX_REPS;
  const reps = Math.max(
    1,
    Math.min(cap, Math.floor(target / Math.max(calibration.wallMs, 1e-3))),
  );
  // A kernel too slow to batch has already produced one honest sample.
  const samples = reps === 1 ? [calibration] : [];
  const wanted =
    calibration.wallMs > SLOW_RUN_MS ? TIMED_BATCHES - 1 : TIMED_BATCHES;
  while (samples.length < wanted) {
    samples.push(await timeBatch(env, bench.encode, reps));
  }
  return {
    wallMs: median(samples.map((sample) => sample.wallMs)) ?? NaN,
    gpuMs: median(
      samples.flatMap((sample) =>
        sample.gpuMs === undefined ? [] : [sample.gpuMs],
      ),
    ),
  };
};

const STORAGE_USAGE =
  GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;

/** The lab only ever allocates plain buffers; a shared one would be a bug worth hearing about. */
const backing = (view: ArrayBufferView): ArrayBuffer => {
  if (view.buffer instanceof ArrayBuffer) return view.buffer;
  throw new Error("expected a view over an ArrayBuffer");
};

const createPool = (device: GPUDevice): Pool => {
  const entries = new Map<string, unknown>();
  const owned: { destroy: () => void }[] = [];

  const memo = <T>(key: string, make: () => T): T => {
    if (!entries.has(key)) entries.set(key, make());
    return entries.get(key) as T;
  };

  const tensor: Pool["tensor"] = (key, precision, make) => {
    const half = isHalf(precision);
    return memo(`tensor:${half ? "f16" : "f32"}:${key}`, () => {
      const raw = memo(`raw:${key}`, make);
      const bits = half ? encodeHalf(raw) : null;
      const data = bits ?? raw;
      const buffer = device.createBuffer({
        size: Math.max(4, data.byteLength),
        usage: STORAGE_USAGE,
      });
      owned.push(buffer);
      device.queue.writeBuffer(
        buffer,
        0,
        backing(data),
        data.byteOffset,
        data.byteLength,
      );
      const values = bits ? decodeHalf(bits).subarray(0, raw.length) : raw;
      return { values, buffer };
    });
  };

  const scratch: Pool["scratch"] = (key, count, precision) =>
    memo(
      `scratch:${precision === "f32" ? "f32" : "f16"}:${count}:${key}`,
      () => {
        const bytes = count * bytesPerElement(precision);
        const buffer = device.createBuffer({
          size: Math.max(4, Math.ceil(bytes / 4) * 4),
          usage: STORAGE_USAGE,
        });
        owned.push(buffer);
        return buffer;
      },
    );

  const texture: Pool["texture"] = (
    key,
    format,
    width,
    height,
    usage,
    values,
  ) =>
    memo(`texture:${format}:${width}x${height}:${usage}:${key}`, () => {
      const created = device.createTexture({
        format,
        size: { width, height },
        usage: usage | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
      });
      owned.push(created);
      if (values) {
        const half = format === "rgba16float";
        const data = half ? encodeHalf(values) : values;
        device.queue.writeTexture(
          { texture: created },
          backing(data),
          {
            offset: data.byteOffset,
            bytesPerRow: width * (half ? 8 : 16),
            rowsPerImage: height,
          },
          { width, height },
        );
      }
      return created;
    });

  const destroy = (): void => {
    for (const resource of owned) resource.destroy();
    owned.length = 0;
    entries.clear();
  };

  return { memo, tensor, scratch, texture, destroy };
};

export const createEnv = async (
  adapter: GPUAdapter,
  options: { quick: boolean; shapes: Shapes },
): Promise<Env> => {
  const wanted: GPUFeatureName[] = ["timestamp-query", "shader-f16"];
  const requiredFeatures = wanted.filter((feature) =>
    adapter.features.has(feature),
  );
  const device = await adapter.requestDevice({ requiredFeatures });
  const timestamps = device.features.has("timestamp-query");
  const env: Env = {
    device,
    shaderF16: device.features.has("shader-f16"),
    quick: options.quick,
    shapes: options.shapes,
    pool: createPool(device),
    querySet: timestamps
      ? device.createQuerySet({ type: "timestamp", count: 2 })
      : null,
    resolveBuffer: device.createBuffer({
      size: TIMESTAMP_BYTES,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    }),
    readback: device.createBuffer({
      size: TIMESTAMP_BYTES,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    }),
    sentinel: device.createBuffer({
      size: TIMESTAMP_BYTES,
      usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    }),
    lost: null,
  };
  void device.lost.then((info) => {
    env.lost = { reason: `${info.reason}: ${info.message}` };
  });
  return env;
};
