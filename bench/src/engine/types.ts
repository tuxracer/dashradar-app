export type EngineOptions = {
  /** Element type of activations and weights on the GPU. Defaults to f16 when the device has shader-f16, else f32. */
  precision?: "f32" | "f16";
  /** "none" runs one kernel per ONNX node, for debugging. Defaults to "all". */
  fusion?: "none" | "all";
  /** Named kernel-variant choices; see `KERNEL_OPTIONS` for the names and values. */
  kernels?: Record<string, string>;
  device?: GPUDevice;
};

export type PlanEntry = { kind: string; nodes: number; outShape: number[] };

export type EngineInfo = {
  precision: string;
  dispatches: number;
  passes: number;
  pipelines: number;
  gpuBytes: number;
  plan: PlanEntry[];
};

export type DispatchTiming = { index: number; kind: string; gpuMs: number };

export type Engine = {
  /** `input` is 1x3x512x512 NCHW, already normalized. */
  run: (
    input: Float32Array,
  ) => Promise<{ dets: Float32Array; labels: Float32Array }>;
  info: EngineInfo;
  /** GPU time per dispatch from timestamp queries, or [] where the device has none. */
  profile: () => Promise<DispatchTiming[]>;
  dispose: () => void;
};
