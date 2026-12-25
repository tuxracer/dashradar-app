import type { Graph } from "../graph";
import type { IndexMap } from "../indexMap";

/** Each fusion can be switched off on its own to bisect a mismatch. */
export type Fusions = {
  /** Transposes, slices and broadcasts become index math in their consumer. */
  views: boolean;
  /** Elementwise chains, concats and gathers are inlined into their consumer. */
  elementwise: boolean;
  /** A scalar multiply ahead of a MatMul becomes a factor on its result. */
  matmulScale: boolean;
  /** Softmax and the MatMul that consumes it run as one kernel. */
  attention: boolean;
  /** The score MatMul joins that kernel too, so the scores are never written. */
  attentionScores: boolean;
  /** Linears reading the same tensor are stacked into one. */
  linearMerge: boolean;
  /** A LayerNorm read only by linears becomes a statistics pass plus folded weights. */
  normFold: boolean;
  /** Activations and residual adds after a row kernel run inside it. */
  post: boolean;
  /** A linear also writes the row statistics the next LayerNorm needs, one invocation per row. */
  statsInline: boolean;
};

export type StepKind =
  | "map"
  | "linear"
  | "conv"
  | "matmul"
  | "softmax"
  | "softmaxMatmul"
  | "attention"
  | "layerNorm"
  | "normStats"
  | "topK";

/** One dispatch: the kernel of `source`, writing the buffer of `out`. */
export type Step = {
  kind: StepKind;
  source: number;
  out: number;
  /** ONNX nodes this dispatch stands for. */
  nodes: number;
};

export type Plan = {
  graph: Graph;
  steps: Step[];
  /** Values that own a GPU buffer, constants and inputs included. */
  materialized: Set<number>;
  /** Graph outputs after following reshapes to the value that holds the data. */
  outputs: number[];
  /**
   * For a value stored in another order than its own shape reads: flat index
   * in the value's shape to position in its buffer. Refs to such a value
   * already index the buffer.
   */
  layouts: Map<number, IndexMap>;
};
