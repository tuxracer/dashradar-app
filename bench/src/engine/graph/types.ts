import type { IndexMap } from "../indexMap";

/** Element class of a tensor: the engine's float type, or 32-bit integers (which also hold bools). */
export type DType = "f" | "i";

export type ConstData = Float32Array | Int32Array;

/**
 * A read of value `v` as a tensor of `shape`: `map` takes a flat index in that
 * shape to a flat index in the value's own shape. Transposes, slices, reshapes
 * and broadcasts all live here, so none of them needs a kernel of its own.
 */
export type Ref = {
  readonly v: number;
  readonly map: IndexMap;
  readonly shape: readonly number[];
  /** Reshape and view values this ref was resolved through, for the plan report. */
  readonly via?: readonly number[];
};

export type EwOp =
  | "id"
  | "add"
  | "sub"
  | "mul"
  | "div"
  | "neg"
  | "sqrt"
  | "exp"
  | "sin"
  | "cos"
  | "tanh"
  | "sigmoid"
  | "relu"
  | "erf"
  | "where"
  | "toFloat"
  | "toInt";

/**
 * Defs a consumer can evaluate one element at a time, so they may be inlined
 * into whichever kernel reads them instead of getting a dispatch.
 */
export type LazyDef =
  | {
      kind: "ew";
      op: EwOp;
      args: Ref[];
      /** "alias" for a reshape (never a kernel), "view" for a transpose, slice or broadcast. */
      view?: "alias" | "view";
    }
  | { kind: "concat"; args: Ref[]; axis: number }
  | { kind: "reduce"; op: "sum" | "max" | "mean"; arg: Ref }
  | {
      kind: "gridSample";
      x: Ref;
      grid: Ref;
      alignCorners: boolean;
      padding: "zeros" | "border";
    }
  | { kind: "gatherElements"; data: Ref; index: Ref; axis: number }
  /** Softmax over a last axis short enough to recompute for every element read. */
  | { kind: "softmaxInline"; x: Ref };

/** Fold of a row kernel's raw result into the elementwise chain that follows it. */
export type Post = {
  /** The value the kernel writes in place of its own. */
  final: number;
  /** Flat index in the kernel's own output shape to flat index in `final`. */
  toFinal: IndexMap;
};

export type LinearDef = {
  kind: "linear";
  x: Ref;
  /** Row-major [outputs, inputs]. */
  weight: Float32Array;
  bias: Float32Array | null;
  inputs: number;
  outputs: number;
  /** Set when the LayerNorm ahead of this linear was folded into it. */
  norm?: { stats: number; gamma: Float32Array; beta: Float32Array };
  /**
   * Set when this kernel also writes the mean and inverse standard deviation
   * of each row it produces, saving the statistics pass of the next LayerNorm.
   */
  rowStats?: { value: number; epsilon: number };
};

export type ConvDef = {
  kind: "conv";
  x: Ref;
  /** [outputs, channels, kernelH, kernelW], as ONNX stores it. */
  weight: Float32Array;
  weightDims: [number, number, number, number];
  bias: Float32Array | null;
  strides: [number, number];
  /** top, left, bottom, right. */
  pads: [number, number, number, number];
};

/** Defs that loop over a row or a reduction axis and so always own a dispatch. */
export type RowDef = (
  | LinearDef
  | ConvDef
  | { kind: "matmul"; a: Ref; b: Ref; alpha: number }
  | { kind: "softmax"; x: Ref }
  | { kind: "softmaxMatmul"; scores: Ref; v: Ref; alpha: number }
  /** softmax(scale * q k) v with the scores never stored: q [.., M, K], k [.., K, N], v [.., N, C]. */
  | { kind: "attention"; q: Ref; k: Ref; v: Ref; scale: number; alpha: number }
  | {
      kind: "layerNorm";
      x: Ref;
      gamma: Float32Array;
      beta: Float32Array;
      epsilon: number;
    }
  | { kind: "normStats"; x: Ref; epsilon: number }
  | { kind: "topK"; x: Ref; k: number; indices: number }
) & { post?: Post };

/** A second buffer written by the kernel of value `of`: TopK's indices, a linear's row statistics. */
export type ExtraDef = { kind: "extra"; of: number };

export type Def = LazyDef | RowDef | ExtraDef;

export type Value = {
  readonly id: number;
  name: string;
  shape: number[];
  dtype: DType;
  /** Present for initializers and for anything folded at load. */
  data?: ConstData;
  def?: Def;
  isInput?: boolean;
  /** ONNX nodes this value stands for, for the plan report. */
  nodes: number;
};

export type Graph = {
  values: Value[];
  inputs: number[];
  outputs: number[];
};
