export type LabParams = Record<string, string | number | boolean>;

export type LabResult = {
  /** Stable across runs and devices, e.g. "linear-384x384/tile4x4/f32/wg8x8". */
  id: string;
  group: string;
  description: string;
  params: LabParams;
  ok: boolean;
  error?: string;
  /** Against the Float64 CPU reference, over the verified subset of outputs. */
  maxAbsError?: number;
  /** Submit to completion per run, where a run is every dispatch the variant needs. */
  wallMsPerRun?: number;
  /** Pass timestamps per run; absent without the `timestamp-query` feature. */
  gpuMsPerRun?: number;
  /** Multiply-accumulates per second of wall time, for arithmetic kernels. */
  gmacPerSec?: number;
};

export type LabReport = {
  adapter: Record<string, string>;
  features: string[];
  limits: Record<string, number>;
  timestampQuery: boolean;
  shaderF16: boolean;
  quick: boolean;
  totalMs: number;
  results: LabResult[];
};

export type LabOptions = {
  onProgress?: (message: string) => void;
  quick?: boolean;
  /** Runs only variants whose id or group contains this substring. */
  only?: string;
  /**
   * Test-only: shrinks every dimension so a software adapter finishes. One of
   * 1, 0.5 or 0.25; anything else is treated as 1. Timings at a scale other
   * than 1 say nothing about the real workload.
   */
  scale?: number;
};

/**
 * How a kernel stores and accumulates: `f32` throughout, `f16-store` for f16
 * buffers with f32 arithmetic, `f16` for f16 buffers and f16 arithmetic.
 */
export type Precision = "f32" | "f16-store" | "f16";

/** Every dimension the experiments use, already multiplied by the test scale. */
export type Shapes = {
  scale: number;
  tokens: number;
  window: number;
  windows: number;
  width: number;
  hidden: number;
  heads: number;
  headDim: number;
  convChannels: number;
  convMap: number;
  projPixels: number;
  projIn: number;
  projInSmall: number;
  projOut: number;
};

export type Tensor = {
  /** The values as the GPU sees them, so f16 tensors hold the rounded numbers. */
  values: Float32Array;
  buffer: GPUBuffer;
};

export type Binding =
  | {
      kind: "storage";
      name: string;
      type: string;
      buffer: GPUBuffer;
      writable?: boolean;
    }
  | { kind: "texture"; name: string; texture: GPUTexture }
  | { kind: "storageTexture"; name: string; texture: GPUTexture };

export type ComputeStep = {
  pipeline: GPUComputePipeline;
  bindGroup: GPUBindGroup;
  dispatch: [number, number, number];
};

/** `maxAbsError` is absent when a check has no reference, only a sanity condition. */
export type Verdict = { maxAbsError?: number; ok: boolean };

export type Timing = { wallMs: number; gpuMs?: number };

export type Bench = {
  /** Encodes `reps` runs; with a query set, stamps slot 0 at the start and slot 1 at the end. */
  encode: (
    encoder: GPUCommandEncoder,
    reps: number,
    stamps: GPUQuerySet | null,
  ) => void;
  /** Executes the kernel itself, so it doubles as the excluded first dispatch. */
  verify: () => Promise<Verdict>;
  /** Replaces the calibrated batch protocol, for the fixed-cost probes. */
  measure?: () => Promise<Timing>;
  macs?: number;
  /** Bytes read plus written per run, for kernels whose point is bandwidth. */
  bytesMoved?: number;
  params?: LabParams;
};

export type Pool = {
  memo: <T>(key: string, make: () => T) => T;
  tensor: (
    key: string,
    precision: Precision,
    make: () => Float32Array,
  ) => Tensor;
  /** A zeroed buffer of `count` elements at the storage width of `precision`. */
  scratch: (key: string, count: number, precision: Precision) => GPUBuffer;
  /** An RGBA float texture, filled from `values` when given. */
  texture: (
    key: string,
    format: GPUTextureFormat,
    width: number,
    height: number,
    usage: GPUTextureUsageFlags,
    values?: Float32Array,
  ) => GPUTexture;
  destroy: () => void;
};

export type Env = {
  device: GPUDevice;
  shaderF16: boolean;
  quick: boolean;
  shapes: Shapes;
  pool: Pool;
  querySet: GPUQuerySet | null;
  resolveBuffer: GPUBuffer;
  readback: GPUBuffer;
  sentinel: GPUBuffer;
  /** Set once the device reports lost; the runner then replaces the whole Env. */
  lost: { reason: string } | null;
};

export type VariantDef = {
  id: string;
  group: string;
  description: string;
  params: LabParams;
  /** Whether quick mode runs it. */
  quick: boolean;
  build: (env: Env) => Promise<Bench>;
};
