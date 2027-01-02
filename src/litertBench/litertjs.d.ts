/**
 * The part of @litertjs/core the benchmark uses, declared by hand under another
 * name. The package's own types widen the global typed-array constructors (`new
 * Uint8Array(buffer)` comes back as `Uint8Array<ArrayBufferLike>`), which breaks
 * type checks all over the app the moment they are loaded. So the page imports
 * "litert-runtime", which vite.config.ts points at the package and TypeScript
 * only knows from here.
 */
declare module "litert-runtime" {
  /** One input or output of a compiled model. */
  export type TensorDetails = {
    readonly name: string;
    readonly index: number;
    readonly dtype: string;
    readonly shape: Int32Array;
  };

  /** Data handed to or returned by a model. Freed by hand, never collected. */
  export class Tensor {
    constructor(data: Float32Array, shape?: number[]);
    moveTo(destination: "wasm" | "webgpu"): Promise<Tensor>;
    toTypedArray(): Float32Array;
    get deleted(): boolean;
    delete(): void;
  }

  /** A model loaded onto an accelerator. */
  export class CompiledModel {
    getInputDetails(): readonly TensorDetails[];
    getOutputDetails(): readonly TensorDetails[];
    run(input: Tensor | Tensor[]): Promise<Tensor[]>;
    get isFullyAccelerated(): boolean;
    delete(): void;
  }

  /** How a model is compiled. */
  export type CompileOptions = {
    accelerator?: "wasm" | "webgpu" | "webnn";
    gpuOptions?: { precision?: "fp16" | "fp32" };
  };

  /** Load the wasm runtime from a directory holding its builds. */
  export const loadLiteRt: (
    path: string,
    options?: { threads?: boolean; jspi?: boolean },
  ) => Promise<unknown>;

  /** Drop the loaded runtime and everything made with it. */
  export const unloadLiteRt: () => void;

  /** Load a model from its bytes or an address and compile it. */
  export const loadAndCompile: (
    model: string | URL | Uint8Array,
    options?: CompileOptions,
  ) => Promise<CompiledModel>;
}
