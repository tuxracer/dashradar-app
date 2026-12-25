import type { Ref } from "../graph";

/** Element type of a GPU buffer: the engine's float type, or one that never changes with it. */
export type Storage = "S" | "f32" | "i32";

export type Resource =
  | { type: "value"; id: number }
  /** Weights and other constants a kernel prepares for itself. */
  | { type: "data"; data: Float32Array; storage: "S" | "f32" };

export type Binding = { resource: Resource; write: boolean };

export type Program = {
  code: string;
  bindings: Binding[];
  /** Workgroup counts for `dispatchWorkgroups`. */
  dispatch: [number, number];
};

/** A buffer operand of a row kernel, reduced to an offset and one stride per axis. */
export type Hot = {
  name: string;
  /** True when the binding is declared `array<vec4<...>>`. */
  packed: boolean;
  offset: number;
  strides: readonly number[];
  shape: readonly number[];
  /** Set when the operand is computed per read instead of bound: the call for a flat index. */
  lazy?: (index: string) => string;
};

/** What a kernel template gets to build its shader with. */
export type Shader = {
  option: (name: string, fallback: string) => string;
  /** Weights as they will read back from a buffer of the engine's float type. */
  stored: (weights: Float32Array) => Float32Array;
  /**
   * Bind a row operand. `inner` is the axis the kernel's inner loop runs along;
   * `pack` asks for a vec4 binding where the layout allows one.
   */
  hot: (ref: Ref, inner: number, pack?: boolean) => Hot;
  data: (data: Float32Array, storage: "S" | "f32", packed: boolean) => string;
  /** Four consecutive elements along the inner axis, starting at scalar index `index`. */
  load4: (operand: Hot | string, index: string, stride: number) => string;
  /** One element as f32. */
  load1: (operand: Hot | string, index: string) => string;
  dot4: (a: string, b: string) => string;
  /** WGSL for a mixed-radix sum: `offset + sum(digit(index; dims) * strides)`. */
  base: (
    dims: readonly number[],
    strides: readonly number[],
    offset: number,
    index: string,
  ) => string;
};

/** A kernel body plus how many invocations it needs. */
export type Kernel = { body: string; invocations: number };
