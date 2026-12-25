export type OverrideOptions = {
  layerNorm?: boolean;
  gemm?: boolean;
  matMul?: boolean;
  softmax?: boolean;
  /** Rows one workgroup of the replacement LayerNorm covers, one invocation each. */
  layerNormRowsPerGroup?: number;
  log?: (line: string) => void;
};

export type OverrideStats = {
  /** Shader modules the runtime created, by program label. */
  seen: Record<string, number>;
  /** Pipelines now running replacement WGSL, by program label. */
  replaced: Record<string, number>;
  failed: Array<{ label: string; reason: string }>;
};

export type OverrideHandle = {
  stats: () => OverrideStats;
  /** Settles once every replacement compiled so far has passed or failed. */
  settled: () => Promise<void>;
  uninstall: () => void;
};

/** Maps the workgroup counts the runtime asked for onto the replacement's geometry. */
export type DispatchRemap = (
  x: number,
  y: number,
  z: number,
) => readonly [number, number, number];

export type Rewrite =
  | { ok: true; code: string; remapDispatch?: DispatchRemap }
  | { ok: false; reason: string };

export type Rewriter = (source: string, options: OverrideOptions) => Rewrite;
