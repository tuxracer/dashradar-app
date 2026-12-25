/// <reference lib="webworker" />
import type { GpuCallCounts } from "./types";

type Counted = keyof GpuCallCounts;

/** Where each counted method lives. Looked up lazily: absent without WebGPU. */
const TARGETS: readonly (readonly [() => object | undefined, Counted])[] = [
  [() => globalThis.GPUDevice?.prototype, "createBindGroup"],
  [() => globalThis.GPUDevice?.prototype, "createBuffer"],
  [() => globalThis.GPUDevice?.prototype, "createComputePipeline"],
  [() => globalThis.GPUCommandEncoder?.prototype, "beginComputePass"],
  [() => globalThis.GPUComputePassEncoder?.prototype, "dispatchWorkgroups"],
  [() => globalThis.GPUQueue?.prototype, "writeBuffer"],
  [() => globalThis.GPUQueue?.prototype, "submit"],
];

/**
 * Count the WebGPU calls made while `work` runs, by wrapping the browser's
 * methods for exactly that long. The wrappers come off again afterwards so
 * timed scans run against untouched prototypes.
 */
export const countGpuCalls = async (
  work: () => Promise<unknown>,
): Promise<GpuCallCounts> => {
  const counts: GpuCallCounts = {
    createBindGroup: 0,
    createBuffer: 0,
    createComputePipeline: 0,
    beginComputePass: 0,
    dispatchWorkgroups: 0,
    writeBuffer: 0,
    submit: 0,
  };
  const restores: (() => void)[] = [];
  for (const [prototypeOf, name] of TARGETS) {
    const prototype = prototypeOf();
    const original: unknown = prototype && Reflect.get(prototype, name);
    if (!prototype || typeof original !== "function") {
      continue;
    }
    Reflect.set(prototype, name, function (this: unknown, ...args: unknown[]) {
      counts[name] += 1;
      return Reflect.apply(original, this, args);
    });
    restores.push(() => Reflect.set(prototype, name, original));
  }
  try {
    await work();
  } finally {
    restores.forEach((restore) => restore());
  }
  return counts;
};
