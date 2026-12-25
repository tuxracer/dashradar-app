import {
  broadcastMap,
  composeMaps,
  sizeOf,
  sliceMap,
  transposeMap,
  applyMap,
} from "../indexMap";
import type { IndexMap } from "../indexMap";
import { EW_OPS, evalLazy, lazyRefs } from "../lazyOps";
import type { OnnxModel, OnnxNode } from "../onnx";
import {
  ONNX_BOOL,
  ONNX_DOUBLE,
  ONNX_FLOAT,
  ONNX_FLOAT16,
  ONNX_INT32,
  ONNX_INT64,
  tensorData,
} from "../onnx";
import type {
  ConstData,
  ConvDef,
  DType,
  Def,
  EwOp,
  Graph,
  LazyDef,
  Ref,
  Value,
} from "./types";

export * from "./types";

const FLOAT_TYPES = [ONNX_FLOAT, ONNX_FLOAT16, ONNX_DOUBLE];
const INT_TYPES = [ONNX_INT32, ONNX_INT64, ONNX_BOOL];

const dtypeOf = (onnxType: number): DType => {
  if (FLOAT_TYPES.includes(onnxType)) {
    return "f";
  }
  if (INT_TYPES.includes(onnxType)) {
    return "i";
  }
  throw new RangeError(`unsupported ONNX element type ${onnxType}`);
};

/** An untransformed read of a whole value. */
export const refOf = (value: Value): Ref => ({
  v: value.id,
  map: [],
  shape: value.shape,
});

/** A further view on top of an existing ref: `map` indexes the ref's shape. */
export const viewOf = (
  ref: Ref,
  map: IndexMap,
  shape: readonly number[],
): Ref => ({
  v: ref.v,
  map: composeMaps(map, ref.shape, ref.map),
  shape,
});

const broadcastShape = (shapes: (readonly number[])[]): number[] => {
  const rank = Math.max(...shapes.map((shape) => shape.length));
  return Array.from({ length: rank }, (_, axis) =>
    Math.max(
      ...shapes.map((shape) => shape[axis - (rank - shape.length)] ?? 1),
    ),
  );
};

const normalizeAxis = (axis: number, rank: number): number =>
  axis < 0 ? axis + rank : axis;

/** Everything one node's lowering needs, with the lookups that can fail made loud. */
type Lowering = {
  node: OnnxNode;
  input: (at: number) => Value;
  has: (at: number) => boolean;
  /** Elements of an input that must be known at load, such as a Reshape's shape. */
  known: (at: number) => ConstData;
  int: (name: string, fallback: number) => number;
  float: (name: string, fallback: number) => number;
  ints: (name: string) => number[] | undefined;
  string: (name: string, fallback: string) => string;
  emit: (
    shape: number[],
    dtype: DType,
    def: Def | ConstData,
    output?: number,
  ) => Value;
};

const floats = (data: ConstData, what: string): Float32Array => {
  if (!(data instanceof Float32Array)) {
    throw new RangeError(`${what} must be a float tensor`);
  }
  return data;
};

const unsupported = (lower: Lowering, why: string): never => {
  throw new RangeError(
    `${lower.node.opType} "${lower.node.name}" is not supported: ${why}`,
  );
};

const alias = (lower: Lowering, shape: number[]): void => {
  const source = lower.input(0);
  lower.emit(shape, source.dtype, {
    kind: "ew",
    op: "id",
    args: [{ v: source.id, map: [], shape }],
    view: "alias",
  });
};

const view = (lower: Lowering, ref: Ref, dtype: DType, output = 0): void => {
  lower.emit(
    [...ref.shape],
    dtype,
    { kind: "ew", op: "id", args: [ref], view: "view" },
    output,
  );
};

const elementwise = (op: EwOp) => (lower: Lowering) => {
  const inputs = lower.node.inputs.map((_, at) => lower.input(at));
  const shape = broadcastShape(inputs.map((input) => input.shape));
  const args = inputs.map((input) =>
    viewOf(refOf(input), broadcastMap(input.shape, shape), shape),
  );
  const dtype = EW_OPS[op].out ?? inputs[inputs.length - 1].dtype;
  lower.emit(shape, dtype, { kind: "ew", op, args });
};

const axesOf = (lower: Lowering, inputAt: number): number[] | undefined =>
  lower.has(inputAt) ? [...lower.known(inputAt)] : lower.ints("axes");

const reduce = (op: "sum" | "max" | "mean") => (lower: Lowering) => {
  const source = lower.input(0);
  const rank = source.shape.length;
  const axes = (axesOf(lower, 1) ?? source.shape.map((_, axis) => axis)).map(
    (axis) => normalizeAxis(axis, rank),
  );
  const kept = source.shape
    .map((_, axis) => axis)
    .filter((axis) => !axes.includes(axis));
  const keptShape = kept.map((axis) => source.shape[axis]);
  const count = sizeOf(axes.map((axis) => source.shape[axis]));
  // Move the reduced axes last and fold them into one, so the kernel only ever
  // sums over a trailing axis.
  const moved = viewOf(
    refOf(source),
    transposeMap(source.shape, [...kept, ...axes]),
    [...keptShape, count],
  );
  const shape =
    lower.int("keepdims", 1) === 1
      ? source.shape.map((dim, axis) => (axes.includes(axis) ? 1 : dim))
      : keptShape;
  lower.emit(shape, source.dtype, { kind: "reduce", op, arg: moved });
};

const LOWERERS: Record<string, (lower: Lowering) => void> = {
  Identity: (lower) => alias(lower, [...lower.input(0).shape]),
  Dropout: (lower) => alias(lower, [...lower.input(0).shape]),
  Cast: (lower) => {
    const source = lower.input(0);
    const to = dtypeOf(lower.int("to", ONNX_FLOAT));
    if (to === source.dtype) {
      alias(lower, [...source.shape]);
      return;
    }
    if (lower.int("to", ONNX_FLOAT) === ONNX_BOOL) {
      unsupported(lower, "float to bool");
    }
    elementwise(to === "f" ? "toFloat" : "toInt")(lower);
  },
  Reshape: (lower) => {
    const source = lower.input(0);
    const wanted = [...lower.known(1)];
    const allowZero = lower.int("allowzero", 0) === 1;
    const shape = wanted.map((dim, axis) =>
      dim === 0 && !allowZero ? source.shape[axis] : dim,
    );
    const free = shape.indexOf(-1);
    if (free >= 0) {
      shape[free] = sizeOf(source.shape) / -sizeOf(shape);
    }
    if (sizeOf(shape) !== sizeOf(source.shape)) {
      unsupported(lower, `cannot reshape [${source.shape}] to [${wanted}]`);
    }
    alias(lower, shape);
  },
  Flatten: (lower) => {
    const { shape } = lower.input(0);
    const axis = normalizeAxis(lower.int("axis", 1), shape.length);
    alias(lower, [sizeOf(shape.slice(0, axis)), sizeOf(shape.slice(axis))]);
  },
  Unsqueeze: (lower) => {
    const { shape } = lower.input(0);
    const axes = axesOf(lower, 1) ?? [];
    const rank = shape.length + axes.length;
    const at = axes.map((axis) => normalizeAxis(axis, rank));
    const rest = [...shape];
    alias(
      lower,
      Array.from({ length: rank }, (_, axis) =>
        at.includes(axis) ? 1 : (rest.shift() ?? 1),
      ),
    );
  },
  Squeeze: (lower) => {
    const { shape } = lower.input(0);
    const axes = axesOf(lower, 1)?.map((axis) =>
      normalizeAxis(axis, shape.length),
    );
    alias(
      lower,
      shape.filter((dim, axis) => (axes ? !axes.includes(axis) : dim !== 1)),
    );
  },
  Transpose: (lower) => {
    const source = lower.input(0);
    const perm =
      lower.ints("perm") ??
      source.shape.map((_, axis) => source.shape.length - 1 - axis);
    const shape = perm.map((axis) => source.shape[axis]);
    view(
      lower,
      viewOf(refOf(source), transposeMap(source.shape, perm), shape),
      source.dtype,
    );
  },
  Slice: (lower) => {
    const source = lower.input(0);
    const rank = source.shape.length;
    const starts = lower.has(1)
      ? [...lower.known(1)]
      : (lower.ints("starts") ?? []);
    const ends = lower.has(2)
      ? [...lower.known(2)]
      : (lower.ints("ends") ?? []);
    const axes =
      (lower.has(3) ? [...lower.known(3)] : lower.ints("axes")) ??
      starts.map((_, at) => at);
    const steps = lower.has(4) ? [...lower.known(4)] : starts.map(() => 1);
    let ref = refOf(source);
    axes.forEach((rawAxis, at) => {
      const axis = normalizeAxis(rawAxis, rank);
      const dim = ref.shape[axis];
      if (steps[at] < 1) {
        unsupported(lower, "non-positive step");
      }
      const clamp = (bound: number) =>
        Math.min(Math.max(bound < 0 ? bound + dim : bound, 0), dim);
      const start = clamp(starts[at]);
      const length = Math.max(
        0,
        Math.ceil((clamp(ends[at]) - start) / steps[at]),
      );
      const shape = ref.shape.map((size, a) => (a === axis ? length : size));
      ref = viewOf(
        ref,
        sliceMap(ref.shape, axis, start, steps[at], length),
        shape,
      );
    });
    view(lower, ref, source.dtype);
  },
  Split: (lower) => {
    const source = lower.input(0);
    const axis = normalizeAxis(lower.int("axis", 0), source.shape.length);
    const count = lower.node.outputs.length;
    const sizes =
      (lower.has(1) ? [...lower.known(1)] : lower.ints("split")) ??
      Array.from({ length: count }, () => source.shape[axis] / count);
    let start = 0;
    sizes.forEach((length, output) => {
      const shape = source.shape.map((dim, a) => (a === axis ? length : dim));
      view(
        lower,
        viewOf(
          refOf(source),
          sliceMap(source.shape, axis, start, 1, length),
          shape,
        ),
        source.dtype,
        output,
      );
      start += length;
    });
  },
  Gather: (lower) => {
    const source = lower.input(0);
    const axis = normalizeAxis(lower.int("axis", 0), source.shape.length);
    const indexShape = lower.input(1).shape;
    const dim = source.shape[axis];
    const indices = [...lower.known(1)].map((index) =>
      index < 0 ? index + dim : index,
    );
    const step = indices.length > 1 ? indices[1] - indices[0] : 1;
    if (
      indexShape.length > 1 ||
      step < 1 ||
      indices.some((index, at) => index !== indices[0] + at * step)
    ) {
      unsupported(
        lower,
        "indices that are not a scalar or an evenly spaced run",
      );
    }
    const sliced = source.shape.map((size, a) =>
      a === axis ? indices.length : size,
    );
    const shape = [
      ...source.shape.slice(0, axis),
      ...indexShape,
      ...source.shape.slice(axis + 1),
    ];
    view(
      lower,
      {
        ...viewOf(
          refOf(source),
          sliceMap(source.shape, axis, indices[0], step, indices.length),
          sliced,
        ),
        shape,
      },
      source.dtype,
    );
  },
  Tile: (lower) => {
    const source = lower.input(0);
    const repeats = [...lower.known(1)];
    if (
      repeats.some((repeat, axis) => repeat !== 1 && source.shape[axis] !== 1)
    ) {
      unsupported(lower, "repeating an axis longer than 1");
    }
    const shape = source.shape.map((dim, axis) => dim * repeats[axis]);
    view(
      lower,
      viewOf(refOf(source), broadcastMap(source.shape, shape), shape),
      source.dtype,
    );
  },
  Expand: (lower) => {
    const source = lower.input(0);
    const shape = broadcastShape([source.shape, [...lower.known(1)]]);
    view(
      lower,
      viewOf(refOf(source), broadcastMap(source.shape, shape), shape),
      source.dtype,
    );
  },
  Concat: (lower) => {
    const inputs = lower.node.inputs.map((_, at) => lower.input(at));
    const axis = normalizeAxis(lower.int("axis", 0), inputs[0].shape.length);
    const shape = inputs[0].shape.map((dim, a) =>
      a === axis
        ? inputs.reduce((sum, input) => sum + input.shape[axis], 0)
        : dim,
    );
    lower.emit(shape, inputs[0].dtype, {
      kind: "concat",
      args: inputs.map(refOf),
      axis,
    });
  },
  Add: elementwise("add"),
  Sub: elementwise("sub"),
  Mul: elementwise("mul"),
  Div: elementwise("div"),
  Neg: elementwise("neg"),
  Sqrt: elementwise("sqrt"),
  Exp: elementwise("exp"),
  Sin: elementwise("sin"),
  Cos: elementwise("cos"),
  Tanh: elementwise("tanh"),
  Sigmoid: elementwise("sigmoid"),
  Relu: elementwise("relu"),
  Erf: elementwise("erf"),
  Where: elementwise("where"),
  ReduceSum: reduce("sum"),
  ReduceMax: reduce("max"),
  ReduceMean: reduce("mean"),
  Shape: (lower) => {
    const { shape } = lower.input(0);
    lower.emit([shape.length], "i", Int32Array.from(shape));
  },
  Constant: (lower) => {
    const attribute = lower.node.attributes.value;
    if (attribute?.kind !== "tensor") {
      unsupported(lower, "only the tensor `value` form");
      return;
    }
    lower.emit(
      attribute.value.dims,
      dtypeOf(attribute.value.dataType),
      tensorData(attribute.value),
    );
  },
  ConstantOfShape: (lower) => {
    const shape = [...lower.known(0)];
    const attribute = lower.node.attributes.value;
    const fill =
      attribute?.kind === "tensor"
        ? tensorData(attribute.value)
        : new Float32Array(1);
    const data =
      fill instanceof Float32Array
        ? new Float32Array(sizeOf(shape))
        : new Int32Array(sizeOf(shape));
    lower.emit(
      shape,
      fill instanceof Float32Array ? "f" : "i",
      data.fill(fill[0]),
    );
  },
  Gemm: (lower) => {
    const x = lower.input(0);
    const weightValue = lower.input(1);
    if (lower.int("transA", 0) !== 0 || weightValue.data === undefined) {
      unsupported(lower, "transA, or a weight that is not an initializer");
    }
    const raw = floats(lower.known(1), "Gemm weight");
    const transB = lower.int("transB", 0) === 1;
    const [outputs, inputs] = transB
      ? weightValue.shape
      : [weightValue.shape[1], weightValue.shape[0]];
    const alpha = lower.float("alpha", 1);
    const weight = new Float32Array(outputs * inputs);
    for (let o = 0; o < outputs; o += 1) {
      for (let k = 0; k < inputs; k += 1) {
        weight[o * inputs + k] =
          alpha * (transB ? raw[o * inputs + k] : raw[k * outputs + o]);
      }
    }
    const beta = lower.float("beta", 1);
    const bias = lower.has(2)
      ? floats(lower.known(2), "Gemm bias").map((value) => value * beta)
      : null;
    lower.emit([x.shape[0], outputs], "f", {
      kind: "linear",
      x: refOf(x),
      weight,
      bias:
        bias &&
        (bias.length === outputs
          ? bias
          : new Float32Array(outputs).fill(bias[0])),
      inputs,
      outputs,
    });
  },
  MatMul: (lower) => {
    const a = lower.input(0);
    const b = lower.input(1);
    if (a.shape.length < 2 || b.shape.length < 2) {
      unsupported(lower, "operands of rank below 2");
    }
    const inner = a.shape[a.shape.length - 1];
    const outer = b.shape[b.shape.length - 1];
    if (b.data instanceof Float32Array && b.shape.length === 2) {
      const weight = new Float32Array(outer * inner);
      for (let o = 0; o < outer; o += 1) {
        for (let k = 0; k < inner; k += 1) {
          weight[o * inner + k] = b.data[k * outer + o];
        }
      }
      lower.emit([...a.shape.slice(0, -1), outer], "f", {
        kind: "linear",
        x: refOf(a),
        weight,
        bias: null,
        inputs: inner,
        outputs: outer,
      });
      return;
    }
    const batch = broadcastShape([a.shape.slice(0, -2), b.shape.slice(0, -2)]);
    const aShape = [...batch, ...a.shape.slice(-2)];
    const bShape = [...batch, ...b.shape.slice(-2)];
    lower.emit([...batch, a.shape[a.shape.length - 2], outer], "f", {
      kind: "matmul",
      a: viewOf(refOf(a), broadcastMap(a.shape, aShape), aShape),
      b: viewOf(refOf(b), broadcastMap(b.shape, bShape), bShape),
      alpha: 1,
    });
  },
  Conv: (lower) => {
    const x = lower.input(0);
    const weightValue = lower.input(1);
    const dims = weightValue.shape;
    const strides = lower.ints("strides") ?? [1, 1];
    const pads = lower.ints("pads") ?? [0, 0, 0, 0];
    if (
      x.shape.length !== 4 ||
      lower.int("group", 1) !== 1 ||
      (lower.ints("dilations") ?? [1, 1]).some((dilation) => dilation !== 1) ||
      lower.string("auto_pad", "NOTSET") !== "NOTSET" ||
      weightValue.data === undefined
    ) {
      unsupported(
        lower,
        "only 2-D, ungrouped, undilated, explicitly padded convolutions",
      );
    }
    const outH =
      Math.floor((x.shape[2] + pads[0] + pads[2] - dims[2]) / strides[0]) + 1;
    const outW =
      Math.floor((x.shape[3] + pads[1] + pads[3] - dims[3]) / strides[1]) + 1;
    lower.emit([x.shape[0], dims[0], outH, outW], "f", {
      kind: "conv",
      x: refOf(x),
      weight: floats(lower.known(1), "Conv weight"),
      weightDims: [dims[0], dims[1], dims[2], dims[3]],
      bias: lower.has(2) ? floats(lower.known(2), "Conv bias") : null,
      strides: [strides[0], strides[1]],
      pads: [pads[0], pads[1], pads[2], pads[3]],
    });
  },
  LayerNormalization: (lower) => {
    const x = lower.input(0);
    const last = x.shape.length - 1;
    if (normalizeAxis(lower.int("axis", -1), x.shape.length) !== last) {
      unsupported(lower, "normalizing over more than the last axis");
    }
    const width = x.shape[last];
    lower.emit([...x.shape], "f", {
      kind: "layerNorm",
      x: refOf(x),
      gamma: floats(lower.known(1), "LayerNormalization scale"),
      beta: lower.has(2)
        ? floats(lower.known(2), "LayerNormalization bias")
        : new Float32Array(width),
      epsilon: lower.float("epsilon", 1e-5),
    });
  },
  Softmax: (lower) => {
    const x = lower.input(0);
    if (
      normalizeAxis(lower.int("axis", -1), x.shape.length) !==
      x.shape.length - 1
    ) {
      unsupported(lower, "an axis other than the last");
    }
    lower.emit([...x.shape], "f", { kind: "softmax", x: refOf(x) });
  },
  GridSample: (lower) => {
    const x = lower.input(0);
    const grid = lower.input(1);
    const padding = lower.string("padding_mode", "zeros");
    const mode = lower.string("mode", "bilinear");
    if (
      (mode !== "bilinear" && mode !== "linear") ||
      (padding !== "zeros" && padding !== "border") ||
      x.shape.length !== 4
    ) {
      unsupported(lower, `mode ${mode} with padding ${padding}`);
      return;
    }
    lower.emit([x.shape[0], x.shape[1], grid.shape[1], grid.shape[2]], "f", {
      kind: "gridSample",
      x: refOf(x),
      grid: refOf(grid),
      alignCorners: lower.int("align_corners", 0) === 1,
      padding,
    });
  },
  GatherElements: (lower) => {
    const data = lower.input(0);
    const index = lower.input(1);
    lower.emit([...index.shape], data.dtype, {
      kind: "gatherElements",
      data: refOf(data),
      index: refOf(index),
      axis: normalizeAxis(lower.int("axis", 0), data.shape.length),
    });
  },
  TopK: (lower) => {
    const x = lower.input(0);
    const last = x.shape.length - 1;
    if (
      normalizeAxis(lower.int("axis", -1), x.shape.length) !== last ||
      lower.int("largest", 1) !== 1
    ) {
      unsupported(lower, "smallest-k, or an axis other than the last");
    }
    const k = lower.known(1)[0];
    const shape = [...x.shape.slice(0, last), k];
    // The indices value is created first so the values def can name it.
    const indices = lower.emit(shape, "i", { kind: "extra", of: -1 }, 1);
    const values = lower.emit(shape, "f", {
      kind: "topK",
      x: refOf(x),
      k,
      indices: indices.id,
    });
    indices.def = { kind: "extra", of: values.id };
  },
};

/** Whether a def can be evaluated one element at a time by whoever reads it. */
export const isLazy = (def: Def): def is LazyDef =>
  def.kind === "ew" ||
  def.kind === "concat" ||
  def.kind === "reduce" ||
  def.kind === "gatherElements" ||
  def.kind === "softmaxInline" ||
  def.kind === "gridSample";

/** Compute a lazy value whose every input is already known. */
const fold = (values: Value[], value: Value): void => {
  const def = value.def;
  if (def === undefined || !isLazy(def) || def.kind === "gridSample") {
    return;
  }
  const refs = lazyRefs(def);
  if (refs.some((ref) => values[ref.v].data === undefined)) {
    return;
  }
  const count = sizeOf(value.shape);
  const data =
    value.dtype === "f" ? new Float32Array(count) : new Int32Array(count);
  const read = (ref: Ref, at: number): number =>
    (values[ref.v].data as ConstData)[applyMap(ref.map, at)];
  for (let index = 0; index < count; index += 1) {
    data[index] = evalLazy(def, value.shape, index, read);
  }
  value.data = data;
  value.def = undefined;
};

/**
 * Turn an ONNX graph into values with defs: shapes resolved, everything that
 * does not depend on the input computed, and every reshape, transpose and
 * slice reduced to an index map on a ref.
 */
export const lowerGraph = (model: OnnxModel): Graph => {
  const values: Value[] = [];
  const byName = new Map<string, Value>();
  const add = (name: string, shape: number[], dtype: DType): Value => {
    const value: Value = { id: values.length, name, shape, dtype, nodes: 0 };
    values.push(value);
    byName.set(name, value);
    return value;
  };
  const inputs = model.inputs.map((info) => {
    if (info.shape.some((dim) => dim < 0)) {
      throw new RangeError(`input "${info.name}" has a dynamic shape`);
    }
    const value = add(info.name, info.shape, dtypeOf(info.elemType));
    value.isInput = true;
    return value.id;
  });
  // Initializers are decoded on first use: most are weights only one node reads.
  const lookup = (name: string): Value => {
    const existing = byName.get(name);
    if (existing !== undefined) {
      return existing;
    }
    const tensor = model.initializers.get(name);
    if (tensor === undefined) {
      throw new RangeError(`"${name}" is read before it is produced`);
    }
    const value = add(name, [...tensor.dims], dtypeOf(tensor.dataType));
    value.data = tensorData(tensor);
    return value;
  };
  for (const node of model.nodes) {
    const lowerer = LOWERERS[node.opType];
    if (
      lowerer === undefined ||
      (node.domain !== "" && node.domain !== "ai.onnx")
    ) {
      throw new RangeError(
        `operator ${node.domain}${node.opType} is not supported`,
      );
    }
    const attribute = (name: string) => node.attributes[name];
    let first = true;
    const lower: Lowering = {
      node,
      has: (at) => (node.inputs[at] ?? "") !== "",
      input: (at) => lookup(node.inputs[at]),
      known: (at) => {
        const { data } = lookup(node.inputs[at]);
        if (data === undefined) {
          throw new RangeError(
            `${node.opType} "${node.name}" input ${at} depends on the model input`,
          );
        }
        return data;
      },
      int: (name, fallback) => {
        const found = attribute(name);
        return found?.kind === "int" ? found.value : fallback;
      },
      float: (name, fallback) => {
        const found = attribute(name);
        return found?.kind === "float" ? found.value : fallback;
      },
      ints: (name) => {
        const found = attribute(name);
        return found?.kind === "ints" ? found.value : undefined;
      },
      string: (name, fallback) => {
        const found = attribute(name);
        return found?.kind === "string" ? found.value : fallback;
      },
      emit: (shape, dtype, def, output = 0) => {
        const value = add(node.outputs[output], shape, dtype);
        if (def instanceof Float32Array || def instanceof Int32Array) {
          value.data = def;
        } else {
          value.def = def;
          fold(values, value);
        }
        value.nodes = first ? 1 : 0;
        first = false;
        return value;
      },
    };
    lowerer(lower);
  }
  const outputs = model.outputs.map((info) => {
    const value = byName.get(info.name);
    if (value === undefined) {
      throw new RangeError(`graph output "${info.name}" is never produced`);
    }
    return value.id;
  });
  return { values, inputs, outputs };
};

/**
 * Whether a convolution's inner loop should run along the kernel's width
 * instead of along channels: true for a patch embedding (few channels, a wide
 * unpadded kernel), false for a 3x3 or 1x1 over many channels.
 */
export const convRunsAlongWidth = (def: ConvDef): boolean => {
  const [, channels, , kernelW] = def.weightDims;
  return (
    def.pads.every((pad) => pad === 0) &&
    kernelW % 4 === 0 &&
    def.strides[1] % 4 === 0 &&
    kernelW >= channels
  );
};
