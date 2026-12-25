/**
 * A WebGPU inference engine for one static ONNX graph. `onnx` reads the file,
 * `graph` turns nodes into values whose reshapes, transposes and slices are
 * index maps, `fusion` decides which values get a dispatch, `wgsl` writes one
 * shader per dispatch, and this file owns the device, buffers and replay.
 */
import {
  BUFFER_ALIGNMENT,
  KERNEL_OPTIONS,
  WANTED_STORAGE_BUFFERS,
} from "./consts";
import { ALL_FUSIONS, planGraph } from "./fusion";
import type { Fusions, Plan } from "./fusion";
import { lowerGraph } from "./graph";
import { sizeOf } from "./indexMap";
import { floatsToHalfBits, readOnnx } from "./onnx";
import type {
  DispatchTiming,
  Engine,
  EngineInfo,
  EngineOptions,
} from "./types";
import { buildProgram, storageOf } from "./wgsl";
import type { Program, Storage } from "./wgsl";

export * from "./consts";
export * from "./types";

const FUSION_NAMES = Object.keys(ALL_FUSIONS) as (keyof Fusions)[];

const checkKernels = (kernels: Record<string, string>): void => {
  for (const [name, choice] of Object.entries(kernels)) {
    if (!KERNEL_OPTIONS[name]?.includes(choice)) {
      throw new RangeError(
        `unknown kernel option ${name}=${choice}; known: ${JSON.stringify(KERNEL_OPTIONS)}`,
      );
    }
  }
};

const acquireDevice = async (wantF16: boolean): Promise<GPUDevice> => {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) {
    throw new Error("WebGPU adapter unavailable");
  }
  const features: GPUFeatureName[] = [];
  if (wantF16 && adapter.features.has("shader-f16")) {
    features.push("shader-f16");
  }
  if (adapter.features.has("timestamp-query")) {
    features.push("timestamp-query");
  }
  return adapter.requestDevice({
    requiredFeatures: features,
    requiredLimits: {
      maxStorageBuffersPerShaderStage: Math.min(
        adapter.limits.maxStorageBuffersPerShaderStage,
        WANTED_STORAGE_BUFFERS,
      ),
    },
  });
};

const bytesPer = (storage: Storage, precision: "f32" | "f16"): number =>
  storage === "S" && precision === "f16" ? 2 : 4;

const alignUp = (bytes: number): number =>
  Math.max(
    BUFFER_ALIGNMENT,
    Math.ceil(bytes / BUFFER_ALIGNMENT) * BUFFER_ALIGNMENT,
  );

/** Upload `data` in the element type `storage` names. */
const createDataBuffer = (
  device: GPUDevice,
  data: Float32Array | Int32Array,
  storage: Storage,
  precision: "f32" | "f16",
): GPUBuffer => {
  const half =
    storage === "S" && precision === "f16" && data instanceof Float32Array;
  const source = half ? floatsToHalfBits(data) : data;
  const buffer = device.createBuffer({
    size: alignUp(source.byteLength),
    usage: GPUBufferUsage.STORAGE,
    mappedAtCreation: true,
  });
  const target = buffer.getMappedRange();
  if (source instanceof Uint16Array) {
    new Uint16Array(target).set(source);
  } else if (source instanceof Float32Array) {
    new Float32Array(target).set(source);
  } else {
    new Int32Array(target).set(source);
  }
  buffer.unmap();
  return buffer;
};

/** Everything `run` needs, and nothing that holds the model's weights in JS memory. */
type Compiled = {
  pipelines: GPUComputePipeline[];
  bindGroups: GPUBindGroup[];
  dispatches: [number, number][];
  kinds: string[];
  input: { buffer: GPUBuffer; count: number };
  outputs: { buffer: GPUBuffer; count: number }[];
  owned: GPUBuffer[];
  info: Omit<EngineInfo, "passes">;
};

/**
 * Plan the graph and create every pipeline, buffer and bind group. Kept apart
 * from `createEngine` so the parsed model, the plan and the weight arrays are
 * unreachable once it returns: closures there would pin them for the engine's
 * lifetime.
 */
const compile = async (
  device: GPUDevice,
  model: Uint8Array,
  options: EngineOptions,
  precision: "f32" | "f16",
): Promise<Compiled> => {
  const kernels = options.kernels ?? {};
  const fusions = Object.fromEntries(
    FUSION_NAMES.map((name) => {
      const choice =
        kernels[`fuse.${name}`] ?? (ALL_FUSIONS[name] ? "on" : "off");
      return [name, options.fusion !== "none" && choice === "on"];
    }),
  ) as Fusions;
  const graph = lowerGraph(readOnnx(model));
  const plan: Plan = planGraph(graph, fusions);
  const { values } = graph;
  if (graph.inputs.length !== 1 || plan.outputs.length !== 2) {
    throw new RangeError("the engine expects one input and two outputs");
  }
  const programs: Program[] = plan.steps.map((step) =>
    buildProgram({ plan, precision, kernels }, step),
  );
  const limit = device.limits.maxStorageBuffersPerShaderStage;
  programs.forEach((program, at) => {
    if (program.bindings.length > limit) {
      throw new RangeError(
        `dispatch ${at} (${plan.steps[at].kind}) binds ${program.bindings.length} buffers; this device allows ${limit}`,
      );
    }
  });

  let gpuBytes = 0;
  const owned: GPUBuffer[] = [];
  const track = (buffer: GPUBuffer): GPUBuffer => {
    owned.push(buffer);
    gpuBytes += buffer.size;
    return buffer;
  };

  // Value buffers. A value's buffer is free again after its last reader, and
  // identical layers ask for identical sizes, so an exact-size pool is enough.
  const lastUse = new Map<number, number>();
  programs.forEach((program, at) => {
    for (const { resource } of program.bindings) {
      if (resource.type === "value") {
        lastUse.set(resource.id, at);
      }
    }
  });
  const [inputId] = graph.inputs;
  const pinned = new Set([inputId, ...plan.outputs]);
  const reuse = kernels.bufferReuse !== "off";
  const valueBuffers = new Map<number, GPUBuffer>();
  const free = new Map<number, GPUBuffer[]>();
  const sizeOfValue = (id: number): number =>
    alignUp(
      sizeOf(values[id].shape) * bytesPer(storageOf(plan, id), precision),
    );
  const bufferFor = (id: number): GPUBuffer => {
    const existing = valueBuffers.get(id);
    if (existing !== undefined) {
      return existing;
    }
    const value = values[id];
    let buffer: GPUBuffer | undefined;
    if (value.data !== undefined) {
      buffer = track(
        createDataBuffer(device, value.data, storageOf(plan, id), precision),
      );
    } else {
      const size = sizeOfValue(id);
      buffer = pinned.has(id) || !reuse ? undefined : free.get(size)?.pop();
      buffer ??= track(
        device.createBuffer({
          size,
          usage:
            GPUBufferUsage.STORAGE |
            GPUBufferUsage.COPY_SRC |
            GPUBufferUsage.COPY_DST,
        }),
      );
    }
    valueBuffers.set(id, buffer);
    return buffer;
  };
  const dataBuffers = new Map<Float32Array, Map<string, GPUBuffer>>();
  const dataBufferFor = (
    data: Float32Array,
    storage: "S" | "f32",
  ): GPUBuffer => {
    const byStorage = dataBuffers.get(data) ?? new Map<string, GPUBuffer>();
    dataBuffers.set(data, byStorage);
    const existing = byStorage.get(storage);
    if (existing !== undefined) {
      return existing;
    }
    const buffer = track(createDataBuffer(device, data, storage, precision));
    byStorage.set(storage, buffer);
    return buffer;
  };
  const resources: GPUBuffer[][] = programs.map((program, at) => {
    const buffers = program.bindings.map(({ resource }) =>
      resource.type === "value"
        ? bufferFor(resource.id)
        : dataBufferFor(resource.data, resource.storage),
    );
    // Release only after this step has all its buffers, so an output can never
    // land on a buffer the same dispatch reads.
    for (const { resource } of program.bindings) {
      if (
        resource.type === "value" &&
        lastUse.get(resource.id) === at &&
        !pinned.has(resource.id) &&
        values[resource.id].data === undefined
      ) {
        const buffer = bufferFor(resource.id);
        free.set(buffer.size, [...(free.get(buffer.size) ?? []), buffer]);
      }
    }
    return buffers;
  });

  const layouts = new Map<string, GPUBindGroupLayout>();
  const layoutFor = (program: Program): GPUBindGroupLayout => {
    const key = program.bindings
      .map(({ write }) => (write ? "w" : "r"))
      .join("");
    let layout = layouts.get(key);
    if (layout === undefined) {
      layout = device.createBindGroupLayout({
        entries: program.bindings.map(({ write }, binding) => ({
          binding,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: write ? "storage" : "read-only-storage" },
        })),
      });
      layouts.set(key, layout);
    }
    return layout;
  };
  const pipelineCache = new Map<string, Promise<GPUComputePipeline>>();
  const pipelines = await Promise.all(
    programs.map((program, at) => {
      let pipeline = pipelineCache.get(program.code);
      if (pipeline === undefined) {
        const module = device.createShaderModule({
          code: program.code,
          label: `${at}:${plan.steps[at].kind}`,
        });
        pipeline = module.getCompilationInfo().then((compilation) => {
          const errors = compilation.messages.filter(
            (message) => message.type === "error",
          );
          if (errors.length > 0) {
            const [{ message, lineNum }] = errors;
            const line = program.code.split("\n")[lineNum - 1];
            throw new Error(
              `shader for dispatch ${at} (${plan.steps[at].kind}) failed: ${message}\n${lineNum}: ${line}`,
            );
          }
          return device.createComputePipelineAsync({
            layout: device.createPipelineLayout({
              bindGroupLayouts: [layoutFor(program)],
            }),
            compute: { module, entryPoint: "main" },
          });
        });
        pipelineCache.set(program.code, pipeline);
      }
      return pipeline;
    }),
  );
  const bindGroups = programs.map((program, at) =>
    device.createBindGroup({
      layout: layoutFor(program),
      entries: resources[at].map((buffer, binding) => ({
        binding,
        resource: { buffer },
      })),
    }),
  );

  return {
    pipelines,
    bindGroups,
    dispatches: programs.map((program) => program.dispatch),
    kinds: plan.steps.map((step) => step.kind),
    input: { buffer: bufferFor(inputId), count: sizeOf(values[inputId].shape) },
    outputs: plan.outputs.map((id) => ({
      buffer: bufferFor(id),
      count: sizeOf(values[id].shape),
    })),
    owned,
    info: {
      precision,
      dispatches: programs.length,
      pipelines: pipelineCache.size,
      gpuBytes,
      plan: plan.steps.map((step) => ({
        kind: step.kind,
        nodes: step.nodes,
        outShape: [...values[step.out].shape],
      })),
    },
  };
};

/**
 * Compile one ONNX model into a fixed list of WebGPU dispatches. Everything is
 * created here: `run` only writes the input, replays the list and maps one
 * buffer.
 */
export const createEngine = async (
  model: Uint8Array,
  options: EngineOptions = {},
): Promise<Engine> => {
  const kernels = options.kernels ?? {};
  checkKernels(kernels);
  const device =
    options.device ?? (await acquireDevice(options.precision !== "f32"));
  const hasF16 = device.features.has("shader-f16");
  if (options.precision === "f16" && !hasF16) {
    throw new Error("precision f16 needs a device with shader-f16");
  }
  const precision = options.precision ?? (hasF16 ? "f16" : "f32");

  const {
    pipelines,
    bindGroups,
    dispatches,
    kinds,
    input,
    outputs,
    owned,
    info,
  } = await compile(device, model, options, precision);
  const [dets, labels] = outputs;
  const staging = device.createBuffer({
    size: alignUp((dets.count + labels.count) * 4),
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const perDispatch = kernels.passes === "perDispatch";

  const encode = (
    encoder: GPUCommandEncoder,
    timestamps?: GPUQuerySet,
  ): void => {
    let pass: GPUComputePassEncoder | undefined;
    dispatches.forEach((dispatch, at) => {
      if (pass === undefined || perDispatch || timestamps !== undefined) {
        pass?.end();
        pass = encoder.beginComputePass(
          timestamps && {
            timestampWrites: {
              querySet: timestamps,
              beginningOfPassWriteIndex: at * 2,
              endOfPassWriteIndex: at * 2 + 1,
            },
          },
        );
      }
      pass.setPipeline(pipelines[at]);
      pass.setBindGroup(0, bindGroups[at]);
      pass.dispatchWorkgroups(...dispatch);
    });
    pass?.end();
  };

  // Runs share the staging buffer, so they queue behind one another.
  let queue: Promise<unknown> = Promise.resolve();
  const run: Engine["run"] = (pixels) => {
    const result = queue.then(async () => {
      if (pixels.length !== input.count) {
        throw new RangeError(
          `input has ${pixels.length} elements, expected ${input.count}`,
        );
      }
      device.queue.writeBuffer(
        input.buffer,
        0,
        pixels.buffer as ArrayBuffer,
        pixels.byteOffset,
        pixels.byteLength,
      );
      const encoder = device.createCommandEncoder();
      encode(encoder);
      encoder.copyBufferToBuffer(dets.buffer, 0, staging, 0, dets.count * 4);
      encoder.copyBufferToBuffer(
        labels.buffer,
        0,
        staging,
        dets.count * 4,
        labels.count * 4,
      );
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const mapped = new Float32Array(staging.getMappedRange());
      const out = {
        dets: mapped.slice(0, dets.count),
        labels: mapped.slice(dets.count, dets.count + labels.count),
      };
      staging.unmap();
      return out;
    });
    queue = result.catch(() => undefined);
    return result;
  };

  const profile: Engine["profile"] = () => {
    if (!device.features.has("timestamp-query")) {
      return Promise.resolve([]);
    }
    const result = queue.then(async (): Promise<DispatchTiming[]> => {
      const count = dispatches.length * 2;
      const querySet = device.createQuerySet({ type: "timestamp", count });
      const resolved = device.createBuffer({
        size: count * 8,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      const readable = device.createBuffer({
        size: count * 8,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
      const encoder = device.createCommandEncoder();
      encode(encoder, querySet);
      encoder.resolveQuerySet(querySet, 0, count, resolved, 0);
      encoder.copyBufferToBuffer(resolved, 0, readable, 0, count * 8);
      device.queue.submit([encoder.finish()]);
      await readable.mapAsync(GPUMapMode.READ);
      const ticks = new BigInt64Array(readable.getMappedRange());
      const timings = kinds.map((kind, index) => ({
        index,
        kind,
        gpuMs: Number(ticks[index * 2 + 1] - ticks[index * 2]) / 1e6,
      }));
      readable.unmap();
      querySet.destroy();
      resolved.destroy();
      readable.destroy();
      return timings;
    });
    queue = result.catch(() => undefined);
    return result;
  };

  return {
    run,
    profile,
    info: {
      ...info,
      gpuBytes: info.gpuBytes + staging.size,
      passes: perDispatch ? dispatches.length : 1,
    },
    dispose: () => {
      owned.forEach((buffer) => buffer.destroy());
      staging.destroy();
      // A device the caller passed in is theirs to keep.
      if (options.device === undefined) {
        device.destroy();
      }
    },
  };
};
