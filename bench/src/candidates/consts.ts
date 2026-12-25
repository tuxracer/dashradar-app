import type { RunnerSpec } from "../worker/types";

export const BASELINE_ID = "baseline";

/** The same path as the baseline, run again: how much two equal paths differ. */
export const CONTROL_ID = "baseline-again";

export const CUSTOM_ID = "ort-custom";
export const ENGINE_ID = "engine";
export const PERTURBED_ID = "test-perturbed";

/**
 * The shipping path: what the app's worker asks onnxruntime-web for, including
 * the provider named as a bare string.
 */
export const BASELINE_SPEC: RunnerSpec = {
  id: BASELINE_ID,
  description: "What the app ships today",
  kind: "ort",
  capture: true,
};

/** Session config key for how many dispatches the runtime batches per submit. */
const dispatchSpec = (count: number): RunnerSpec => ({
  id: `ort-dispatch-${count}`,
  description: `Submits GPU work every ${count} dispatches instead of 16`,
  kind: "ort",
  capture: true,
  sessionOptions: {
    extra: {
      ep: {
        webgpuexecutionprovider: { maxNumPendingDispatches: String(count) },
      },
    },
  },
});

const optimizationSpec = (level: string): RunnerSpec => ({
  id: `ort-opt-${level}`,
  description: `Graph optimization level "${level}" instead of "all"`,
  kind: "ort",
  capture: true,
  sessionOptions: { graphOptimizationLevel: level },
});

/**
 * The runtime's own session with some of its shaders swapped for versions
 * that drop the shared-memory tile and its barriers. No graph capture, so the
 * comparison is against ort-plain, not the baseline.
 */
const overrideSpec = (
  name: string,
  description: string,
  shaderOverrides: RunnerSpec["shaderOverrides"],
): RunnerSpec => ({
  id: `ort-swap-${name}`,
  description,
  kind: "ort",
  capture: false,
  shaderOverrides,
});

/** The engine with one setting moved, to learn which kernels this GPU prefers. */
export const ENGINE_VARIANT_SPECS: readonly RunnerSpec[] = [
  {
    id: "engine-rowstats",
    description: "Engine with LayerNorm statistics folded into the next kernel",
    kind: "engine",
    engineOptions: { kernels: { "fuse.statsInline": "on" } },
  },
  {
    id: "engine-f32",
    description: "Engine storing 32-bit floats instead of 16-bit",
    kind: "engine",
    engineOptions: { precision: "f32" },
  },
  {
    id: "engine-unfused",
    description: "Engine with one kernel per graph node, for debugging",
    kind: "engine",
    engineOptions: { fusion: "none" },
  },
];

/** Candidates every build offers. Each differs from the baseline in one thing. */
export const STANDARD_SPECS: readonly RunnerSpec[] = [
  {
    ...BASELINE_SPEC,
    id: CONTROL_ID,
    description: "The baseline a second time, as a control",
  },
  {
    id: "ort-plain",
    description: "No graph capture, inputs and outputs through the CPU",
    kind: "ort",
    capture: false,
  },
  {
    id: "ort-capture-object",
    description: "Graph capture asked for in the form the runtime forwards",
    kind: "ort",
    capture: true,
    providerObjectForm: true,
  },
  overrideSpec("layernorm", "ort-plain with a barrier-free LayerNorm", {
    layerNorm: true,
  }),
  overrideSpec("matmul", "ort-plain with barrier-free Gemm and MatMul", {
    gemm: true,
    matMul: true,
  }),
  overrideSpec("all", "ort-plain with every replacement shader", {
    layerNorm: true,
    gemm: true,
    matMul: true,
    softmax: true,
  }),
  dispatchSpec(4),
  dispatchSpec(64),
  dispatchSpec(256),
  optimizationSpec("basic"),
  optimizationSpec("disabled"),
  optimizationSpec("extended"),
];

/** Standard candidates a quick run leaves unticked, to keep it short. */
export const QUICK_UNTICKED: readonly string[] = [
  "engine-f32",
  "engine-unfused",
  "ort-swap-matmul",
  "ort-dispatch-4",
  "ort-dispatch-256",
  "ort-opt-basic",
  "ort-opt-disabled",
  "ort-opt-extended",
];
