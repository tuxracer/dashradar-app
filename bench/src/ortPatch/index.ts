/// <reference types="@webgpu/types" />
import {
  GEMM_LABEL,
  LAYER_NORM_LABEL,
  MAT_MUL_LABEL,
  SKIP_LAYER_NORM_LABEL,
  SOFTMAX_LABEL,
} from "./consts";
import { rewriteLayerNorm, rewriteSkipLayerNorm } from "./layerNorm";
import { rewritePackedMatMul } from "./matMul";
import { rewriteSoftmax } from "./softmax";
import type {
  DispatchRemap,
  OverrideHandle,
  OverrideOptions,
  OverrideStats,
  Rewriter,
} from "./types";

export * from "./consts";
export * from "./types";

/** A replacement module waiting for the runtime to build a pipeline from its original. */
type Plan = {
  label: string;
  module: GPUShaderModule;
  /** The replacement's compile error, or undefined once it compiled clean. */
  compileError: Promise<string | undefined>;
  remapDispatch?: DispatchRemap;
};

type Swap = { pipeline: GPUComputePipeline; remapDispatch?: DispatchRemap };

type PassState = { original: GPUComputePipeline; swap: Swap };

const rewritersFor = (options: OverrideOptions): Map<string, Rewriter> => {
  const rewriters = new Map<string, Rewriter>();
  if (options.layerNorm) {
    rewriters.set(LAYER_NORM_LABEL, rewriteLayerNorm);
    rewriters.set(SKIP_LAYER_NORM_LABEL, rewriteSkipLayerNorm);
  }
  if (options.gemm) {
    rewriters.set(GEMM_LABEL, rewritePackedMatMul);
  }
  if (options.matMul) {
    rewriters.set(MAT_MUL_LABEL, rewritePackedMatMul);
  }
  if (options.softmax) {
    rewriters.set(SOFTMAX_LABEL, rewriteSoftmax);
  }
  return rewriters;
};

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Swap the WGSL of chosen onnxruntime-web WebGPU kernels for our own, from
 * outside the runtime. Call in the worker before the session is created.
 *
 * The runtime labels every shader module with its program name and builds its
 * pipelines against an explicit bind group layout, so a second pipeline built
 * from rewritten source with the same layout accepts the runtime's own bind
 * groups. The runtime keeps its original pipeline; the swap happens when that
 * pipeline is set on a pass, and only after the replacement has compiled, so
 * a rewrite a driver rejects costs nothing but a `failed` entry.
 */
export const installShaderOverrides = (
  options: OverrideOptions,
): OverrideHandle => {
  const stats: OverrideStats = { seen: {}, replaced: {}, failed: [] };
  const log = options.log ?? (() => {});
  const pending = new Set<Promise<unknown>>();
  const inert: OverrideHandle = {
    stats: () => stats,
    settled: async () => {},
    uninstall: () => {},
  };
  if (
    typeof GPUDevice === "undefined" ||
    typeof GPUComputePassEncoder === "undefined"
  ) {
    log("ortPatch: WebGPU is not exposed in this scope; nothing installed");
    return inert;
  }

  const rewriters = rewritersFor(options);
  const plans = new WeakMap<GPUShaderModule, Plan>();
  const swaps = new WeakMap<GPUComputePipeline, Swap>();
  const passes = new WeakMap<GPUComputePassEncoder, PassState>();
  let active = true;

  const count = (bucket: Record<string, number>, label: string) => {
    bucket[label] = (bucket[label] ?? 0) + 1;
  };
  const fail = (label: string, reason: string) => {
    stats.failed.push({ label, reason });
    log(`ortPatch: ${label} left on the stock shader: ${reason}`);
  };
  const track = <T>(work: Promise<T>): Promise<T> => {
    pending.add(work);
    void work.finally(() => pending.delete(work)).catch(() => {});
    return work;
  };

  const device = GPUDevice.prototype;
  const pass = GPUComputePassEncoder.prototype;
  const stock = {
    createShaderModule: device.createShaderModule,
    createComputePipeline: device.createComputePipeline,
    createComputePipelineAsync: device.createComputePipelineAsync,
    setPipeline: pass.setPipeline,
    dispatchWorkgroups: pass.dispatchWorkgroups,
    dispatchWorkgroupsIndirect: pass.dispatchWorkgroupsIndirect,
  };

  /** Build the replacement pipeline; resolves undefined, never rejects, when it cannot be used. */
  const buildReplacement = (
    owner: GPUDevice,
    descriptor: GPUComputePipelineDescriptor,
    plan: Plan,
  ): Promise<GPUComputePipeline | undefined> =>
    track(
      stock.createComputePipelineAsync
        .call(owner, {
          ...descriptor,
          compute: { ...descriptor.compute, module: plan.module },
        })
        .then(
          (pipeline) => pipeline,
          async (error: unknown) => {
            const compileError = await plan.compileError;
            fail(plan.label, compileError ?? messageOf(error));
            return undefined;
          },
        ),
    );

  /**
   * The plan for a pipeline's module, if its bind groups will fit a second
   * pipeline. Under an automatic layout they would not: each pipeline gets a
   * private layout, and the runtime's bind groups belong to the original's.
   */
  const planFor = (descriptor: GPUComputePipelineDescriptor) => {
    const plan = active ? plans.get(descriptor.compute.module) : undefined;
    if (plan && descriptor.layout === "auto") {
      fail(
        plan.label,
        "the runtime built this pipeline with an automatic layout",
      );
      return undefined;
    }
    return plan;
  };

  const adopt = (
    original: GPUComputePipeline,
    replacement: GPUComputePipeline | undefined,
    plan: Plan,
  ) => {
    if (!replacement) {
      return;
    }
    swaps.set(original, {
      pipeline: replacement,
      remapDispatch: plan.remapDispatch,
    });
    count(stats.replaced, plan.label);
    log(`ortPatch: ${plan.label} now runs the replacement shader`);
  };

  const wrapped = {
    createShaderModule(
      this: GPUDevice,
      descriptor: GPUShaderModuleDescriptor,
    ): GPUShaderModule {
      const original = stock.createShaderModule.call(this, descriptor);
      if (!active) {
        return original;
      }
      const label = descriptor.label ?? "";
      count(stats.seen, label);
      const rewriter = rewriters.get(label);
      if (!rewriter) {
        return original;
      }
      const rewrite = rewriter(descriptor.code, options);
      if (!rewrite.ok) {
        fail(label, rewrite.reason);
        return original;
      }
      // The scope keeps a compile failure away from the runtime's own
      // uncaptured-error handler; the pipeline build below reports it instead.
      this.pushErrorScope("validation");
      const module = stock.createShaderModule.call(this, {
        ...descriptor,
        code: rewrite.code,
      });
      const compileError = this.popErrorScope().then(
        (error) => error?.message,
        messageOf,
      );
      plans.set(original, {
        label,
        module,
        compileError,
        remapDispatch: rewrite.remapDispatch,
      });
      return original;
    },

    createComputePipelineAsync(
      this: GPUDevice,
      descriptor: GPUComputePipelineDescriptor,
    ): Promise<GPUComputePipeline> {
      const original = stock.createComputePipelineAsync.call(this, descriptor);
      const plan = planFor(descriptor);
      if (!plan) {
        return original;
      }
      // Held until the replacement settles, so the runtime never dispatches
      // on a pipeline whose swap is still undecided.
      const replacement = buildReplacement(this, descriptor, plan);
      return original.then(async (pipeline) => {
        adopt(pipeline, await replacement, plan);
        return pipeline;
      });
    },

    createComputePipeline(
      this: GPUDevice,
      descriptor: GPUComputePipelineDescriptor,
    ): GPUComputePipeline {
      const original = stock.createComputePipeline.call(this, descriptor);
      const plan = planFor(descriptor);
      if (plan) {
        // No way to wait here: the stock pipeline runs until the swap lands.
        void buildReplacement(this, descriptor, plan).then((replacement) =>
          adopt(original, replacement, plan),
        );
      }
      return original;
    },

    setPipeline(
      this: GPUComputePassEncoder,
      pipeline: GPUComputePipeline,
    ): undefined {
      const swap = active ? swaps.get(pipeline) : undefined;
      if (!swap) {
        passes.delete(this);
        return stock.setPipeline.call(this, pipeline);
      }
      passes.set(this, { original: pipeline, swap });
      return stock.setPipeline.call(this, swap.pipeline);
    },

    dispatchWorkgroups(
      this: GPUComputePassEncoder,
      x: number,
      y: number = 1,
      z: number = 1,
    ): undefined {
      const remap = passes.get(this)?.swap.remapDispatch;
      if (!remap) {
        return stock.dispatchWorkgroups.call(this, x, y, z);
      }
      const [groupsX, groupsY, groupsZ] = remap(x, y, z);
      return stock.dispatchWorkgroups.call(this, groupsX, groupsY, groupsZ);
    },

    dispatchWorkgroupsIndirect(
      this: GPUComputePassEncoder,
      indirectBuffer: GPUBuffer,
      indirectOffset: number,
    ): undefined {
      // Counts in a buffer cannot be remapped, so such a dispatch goes back
      // to the pipeline those counts were computed for.
      const state = passes.get(this);
      if (state?.swap.remapDispatch) {
        passes.delete(this);
        stock.setPipeline.call(this, state.original);
      }
      return stock.dispatchWorkgroupsIndirect.call(
        this,
        indirectBuffer,
        indirectOffset,
      );
    },
  };

  Object.assign(device, {
    createShaderModule: wrapped.createShaderModule,
    createComputePipeline: wrapped.createComputePipeline,
    createComputePipelineAsync: wrapped.createComputePipelineAsync,
  });
  Object.assign(pass, {
    setPipeline: wrapped.setPipeline,
    dispatchWorkgroups: wrapped.dispatchWorkgroups,
    dispatchWorkgroupsIndirect: wrapped.dispatchWorkgroupsIndirect,
  });

  return {
    stats: () => stats,
    settled: async () => {
      while (pending.size > 0) {
        await Promise.allSettled([...pending]);
      }
    },
    uninstall: () => {
      // Another wrapper may sit on top of ours by now; restoring over it would
      // drop it, so each method goes back only if it is still ours. Either way
      // the flag turns what remains into a pass-through.
      active = false;
      const restore = <T extends object>(target: T, methods: Partial<T>) => {
        for (const name of Object.keys(methods) as (keyof T)[]) {
          if (target[name] === wrapped[name as keyof typeof wrapped]) {
            target[name] = methods[name] as T[keyof T];
          }
        }
      };
      restore(device, {
        createShaderModule: stock.createShaderModule,
        createComputePipeline: stock.createComputePipeline,
        createComputePipelineAsync: stock.createComputePipelineAsync,
      });
      restore(pass, {
        setPipeline: stock.setPipeline,
        dispatchWorkgroups: stock.dispatchWorkgroups,
        dispatchWorkgroupsIndirect: stock.dispatchWorkgroupsIndirect,
      });
    },
  };
};
