import type { DType, EwOp, LazyDef, Ref } from "../graph/types";
import { sizeOf, weightsOf } from "../indexMap";

const ERF_P = 0.327_591_1;
const ERF_A = [
  0.254_829_592, -0.284_496_736, 1.421_413_741, -1.453_152_027, 1.061_405_429,
];

/**
 * erf by Abramowitz and Stegun 7.1.26, absolute error under 1.5e-7. The same
 * formula is in the shader prelude, so a folded constant and a GPU result agree.
 */
export const erf = (x: number): number => {
  const t = 1 / (1 + ERF_P * Math.abs(x));
  const poly = ERF_A.reduceRight((sum, a) => (sum + a) * t, 0);
  const y = 1 - poly * Math.exp(-x * x);
  return x < 0 ? -y : y;
};

/** WGSL helpers every generated shader may call. */
export const WGSL_PRELUDE = /* wgsl */ `
fn erf_(x: f32) -> f32 {
  let t = 1.0 / (1.0 + ${ERF_P} * abs(x));
  let poly = ((((${ERF_A[4]} * t + ${ERF_A[3]}) * t + ${ERF_A[2]}) * t + ${ERF_A[1]}) * t + ${ERF_A[0]}) * t;
  let y = 1.0 - poly * exp(-x * x);
  return select(y, -y, x < 0.0);
}
fn sigmoid_(x: f32) -> f32 { return 1.0 / (1.0 + exp(-x)); }
`;

type EwSpec = {
  cpu: (...args: number[]) => number;
  wgsl: (...args: string[]) => string;
  /** Element class of the result, when it is not simply that of the last argument. */
  out?: DType;
};

export const EW_OPS: Record<EwOp, EwSpec> = {
  id: { cpu: (a) => a, wgsl: (a) => a },
  add: { cpu: (a, b) => a + b, wgsl: (a, b) => `(${a} + ${b})` },
  sub: { cpu: (a, b) => a - b, wgsl: (a, b) => `(${a} - ${b})` },
  mul: { cpu: (a, b) => a * b, wgsl: (a, b) => `(${a} * ${b})` },
  div: { cpu: (a, b) => a / b, wgsl: (a, b) => `(${a} / ${b})` },
  neg: { cpu: (a) => -a, wgsl: (a) => `(-${a})` },
  sqrt: { cpu: Math.sqrt, wgsl: (a) => `sqrt(${a})` },
  exp: { cpu: Math.exp, wgsl: (a) => `exp(${a})` },
  sin: { cpu: Math.sin, wgsl: (a) => `sin(${a})` },
  cos: { cpu: Math.cos, wgsl: (a) => `cos(${a})` },
  tanh: { cpu: Math.tanh, wgsl: (a) => `tanh(${a})` },
  sigmoid: {
    cpu: (a) => 1 / (1 + Math.exp(-a)),
    wgsl: (a) => `sigmoid_(${a})`,
  },
  relu: { cpu: (a) => Math.max(a, 0), wgsl: (a) => `max(${a}, 0.0)` },
  erf: { cpu: erf, wgsl: (a) => `erf_(${a})` },
  where: {
    cpu: (c, a, b) => (c !== 0 ? a : b),
    wgsl: (c, a, b) => `select(${b}, ${a}, ${c} != 0)`,
  },
  toFloat: { cpu: (a) => a, wgsl: (a) => `f32(${a})`, out: "f" },
  toInt: { cpu: Math.trunc, wgsl: (a) => `i32(${a})`, out: "i" },
};

/** The refs a lazy def reads, in a fixed order. */
export const lazyRefs = (def: LazyDef): Ref[] => {
  switch (def.kind) {
    case "ew":
    case "concat":
      return def.args;
    case "reduce":
      return [def.arg];
    case "gridSample":
      return [def.x, def.grid];
    case "softmaxInline":
      return [def.x];
    case "gatherElements":
      return [def.data, def.index];
  }
};

/** Which concat input holds output element `index`, and where in it. */
export const concatSource = (
  shape: readonly number[],
  axis: number,
  args: readonly Ref[],
  index: number,
): [arg: number, at: number] => {
  const inner = sizeOf(shape.slice(axis + 1));
  const along = Math.floor(index / inner) % shape[axis];
  const outer = Math.floor(index / (inner * shape[axis]));
  let start = 0;
  for (let arg = 0; arg < args.length; arg += 1) {
    const extent = args[arg].shape[axis];
    if (along < start + extent) {
      return [
        arg,
        (outer * extent + (along - start)) * inner + (index % inner),
      ];
    }
    start += extent;
  }
  throw new RangeError("concat index out of range");
};

/**
 * One element of a lazy def on the CPU. Used to fold constants at load, and as
 * the reference the generated WGSL has to agree with. GridSample is not here:
 * nothing folds through it.
 */
export const evalLazy = (
  def: LazyDef,
  shape: readonly number[],
  index: number,
  read: (ref: Ref, at: number) => number,
): number => {
  switch (def.kind) {
    case "ew":
      return EW_OPS[def.op].cpu(...def.args.map((arg) => read(arg, index)));
    case "concat": {
      const [arg, at] = concatSource(shape, def.axis, def.args, index);
      return read(def.args[arg], at);
    }
    case "reduce": {
      const count = def.arg.shape[def.arg.shape.length - 1];
      let acc = def.op === "max" ? -Infinity : 0;
      for (let j = 0; j < count; j += 1) {
        const value = read(def.arg, index * count + j);
        acc = def.op === "max" ? Math.max(acc, value) : acc + value;
      }
      return def.op === "mean" ? acc / count : acc;
    }
    case "gatherElements": {
      const dataShape = def.data.shape;
      const weights = weightsOf(dataShape);
      const outWeights = weightsOf(shape);
      const picked = read(def.index, index);
      const along = picked < 0 ? picked + dataShape[def.axis] : picked;
      const own = Math.floor(index / outWeights[def.axis]) % shape[def.axis];
      // Output and data share every coordinate except the gathered axis.
      let at = along * weights[def.axis];
      let rest = index - own * outWeights[def.axis];
      for (let axis = 0; axis < shape.length; axis += 1) {
        if (axis === def.axis) {
          continue;
        }
        const digit = Math.floor(rest / outWeights[axis]);
        rest -= digit * outWeights[axis];
        at += digit * weights[axis];
      }
      return read(def.data, at);
    }
    case "softmaxInline": {
      const count = shape[shape.length - 1];
      const row = index - (index % count);
      const scores = Array.from({ length: count }, (_, j) =>
        read(def.x, row + j),
      );
      const top = Math.max(...scores);
      const sum = scores.reduce(
        (total, score) => total + Math.exp(score - top),
        0,
      );
      return Math.exp(read(def.x, index) - top) / sum;
    }
    case "gridSample":
      throw new RangeError("GridSample is not evaluated on the CPU");
  }
};
