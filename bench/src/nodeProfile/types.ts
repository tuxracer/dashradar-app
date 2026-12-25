/** One GPU program of one graph node, averaged over the timed scans. */
export type NodeTiming = {
  /** Node name from the ONNX graph, the key back to the export. */
  node: string;
  /** ONNX operator type. */
  op: string;
  /** Shader program the runtime dispatched for it. */
  program: string;
  /** Average GPU milliseconds per scan. */
  ms: number;
  /** Dispatches per scan. */
  count: number;
  /** Input and output shapes as the runtime printed them, when it did. */
  shapes?: string;
  /** Shader cache key, which identifies the shader variant. */
  cacheKey?: string;
};

export type NodeProfile = {
  /** Scans averaged over, the first (shader compiling) one left out. */
  scans: number;
  /** False where the device has no timestamp queries, leaving no rows. */
  gpuTimed: boolean;
  /** GPU milliseconds per scan across every row, including those cut off. */
  totalMs: number;
  /** How many rows existed before the cap. */
  rowCount: number;
  /** Dispatches per scan across every row. */
  dispatches: number;
  nodes: NodeTiming[];
};
