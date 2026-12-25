import type { DetectionClass } from "@/lib/detectionModels";
import type { OperationProfile } from "@/lib/operationProfile";
import type { NodeProfile } from "../nodeProfile";
import type { OverrideOptions, OverrideStats } from "../ortPatch";

/** Stage timings a runner reports for one run, in milliseconds by stage name. */
export type StageMs = Record<string, number>;

export type RunnerOutput = {
  dets: Float32Array;
  labels: Float32Array;
  stageMs: StageMs;
};

/** WebGPU calls one run made, counted by wrapping the browser's own methods. */
export type GpuCallCounts = {
  createBindGroup: number;
  createBuffer: number;
  createComputePipeline: number;
  beginComputePass: number;
  dispatchWorkgroups: number;
  writeBuffer: number;
  submit: number;
};

/** What a runner learned while loading. Plain JSON, copied into the results. */
export type RunnerInfo = {
  /** Session or engine creation plus its first, shader-compiling run. */
  loadMs: number;
  /** Whether the run path uses GPU buffers for input and output. */
  gpuIo: boolean;
  /** Why a requested graph capture fell back to a plain session, if it did. */
  captureError?: string;
  /** Shape of the `labels` output. */
  labelsDims: readonly number[];
  /** Session options as passed to the runtime, for the record. */
  sessionOptions?: unknown;
  /** The WebGPU calls of one warmed-up run. */
  gpuCalls?: GpuCallCounts;
  /**
   * Whether graph capture is really replaying, inferred from the calls above: a
   * replayed run dispatches work without building a single bind group.
   */
  captureEngaged?: boolean;
  /** Features of the device the runtime acquired. */
  deviceFeatures?: string[];
  /** Which runtime shaders were swapped for replacements, and which were not. */
  shaderOverrides?: OverrideStats;
  /** The purpose-built engine's own description of itself. */
  engineInfo?: unknown;
};

/**
 * One way of running the model. `load` builds it and warms it up, `run` takes
 * the normalized CHW input the app's preprocess produces.
 */
export type Runner = {
  load: (weights: Uint8Array) => Promise<RunnerInfo>;
  run: (input: Float32Array<ArrayBuffer>) => Promise<RunnerOutput>;
  dispose: () => Promise<void>;
  /** Present on runners that can hand over an operation profile. */
  endProfile?: () => string[];
};

/** A runner the page can ask a worker to build. */
export type RunnerSpec = {
  id: string;
  /** One line saying what differs from the baseline. */
  description: string;
  kind: "ort" | "engine";
  /** Ask for graph capture with GPU buffers in and out, as the app does. */
  capture?: boolean;
  /**
   * Name the provider as `{ name: "webgpu" }` rather than `"webgpu"`. The
   * runtime only forwards the capture flag to the provider in this form.
   */
  providerObjectForm?: boolean;
  /** Extra onnxruntime session options, merged over the defaults. */
  sessionOptions?: Record<string, unknown>;
  /** Runtime shaders to swap for barrier-free replacements. */
  shaderOverrides?: Omit<OverrideOptions, "log">;
  /** Options handed to the purpose-built engine. */
  engineOptions?: Record<string, unknown>;
  /** Test only: corrupt the outputs so the match check has to fail. */
  perturb?: boolean;
};

export type GpuProbe = {
  supported: boolean;
  /** Why not, in plain words. */
  reason?: string;
  shaderF16: boolean;
  /** Set when the page was told to run without shader-f16 (local testing). */
  f16Waived: boolean;
  adapter?: {
    vendor: string;
    architecture: string;
    device: string;
    description: string;
  };
  features: string[];
  limits: Record<string, number>;
  crossOriginIsolated: boolean;
  wasmThreads: number;
  hardwareConcurrency: number;
  ortVersion: string;
};

export type WeightsInfo = {
  url: string;
  bytes: number;
  fromCache: boolean;
  downloadMs: number;
};

export type LoadedInfo = RunnerInfo & {
  headWidth: number;
  classes: readonly DetectionClass[];
  weights: WeightsInfo;
};

export type ScanReply = {
  preprocessMs: number;
  inferenceMs: number;
  decodeMs: number;
  stageMs: StageMs;
  /** Detections at the app's threshold, as the app would have published. */
  detectionCount: number;
  dets: Float32Array;
  labels: Float32Array;
};

export type ProfileReply = {
  nodes: NodeProfile;
  operations: OperationProfile;
  /** The first few raw GPU events, kept so a format change is visible. */
  sampleEvents: string[];
  lineCount: number;
};

export type WorkerRequest =
  | { id: number; type: "probe"; waiveShaderF16: boolean }
  | {
      id: number;
      type: "load";
      modelUrl: string;
      spec: RunnerSpec;
      profile: boolean;
    }
  | { id: number; type: "scan"; frame: ImageBitmap }
  | { id: number; type: "end-profile" }
  | { id: number; type: "dispose" };

export type WorkerReply =
  | { id: number; type: "progress"; text: string }
  | { id: number; type: "error"; message: string }
  | { id: number; type: "probe"; probe: GpuProbe }
  | { id: number; type: "load"; info: LoadedInfo }
  | { id: number; type: "scan"; scan: ScanReply }
  | { id: number; type: "end-profile"; profile: ProfileReply }
  | { id: number; type: "dispose" };
