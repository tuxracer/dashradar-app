import type { Plan, Step } from "../fusion";
import { isLazy } from "../graph";
import type { LazyDef, Ref, RowDef } from "../graph";
import {
  composeMaps,
  mapKey,
  mapToWgsl,
  sizeOf,
  stridedOver,
  weightsOf,
} from "../indexMap";
import type { IndexMap } from "../indexMap";
import { EW_OPS, WGSL_PRELUDE } from "../lazyOps";
import { roundToHalf } from "../onnx";
import { MAX_DISPATCH, ROW_KERNELS } from "./kernels";
import type { Binding, Hot, Program, Resource, Shader, Storage } from "./types";

export * from "./types";

export type ProgramContext = {
  plan: Plan;
  precision: "f32" | "f16";
  kernels: Record<string, string>;
};

/** Element type a value's buffer is stored in. */
export const storageOf = (plan: Plan, id: number): Storage => {
  const value = plan.graph.values[id];
  if (value.dtype === "i") {
    return "i32";
  }
  // Inputs and outputs cross to JS as f32, and row statistics feed a
  // subtraction that half precision would not survive.
  const writer =
    value.def?.kind === "extra"
      ? plan.graph.values[value.def.of].def
      : undefined;
  const isStats =
    value.def?.kind === "normStats" ||
    (writer?.kind === "linear" && writer.rowStats?.value === id);
  const fixed = value.isInput || plan.outputs.includes(id) || isStats;
  return fixed ? "f32" : "S";
};

const floatLiteral = (value: number): string => {
  const finite = Number.isFinite(value)
    ? value
    : Math.sign(value) * 3.402_823_4e38;
  const text = String(finite);
  const typed = /[.e]/.test(text) ? text : `${text}.0`;
  return finite < 0 ? `(${typed})` : typed;
};

/** Generate the shader for one step, with the buffers it binds. */
export const buildProgram = (context: ProgramContext, step: Step): Program => {
  const { plan, precision, kernels } = context;
  const { values } = plan.graph;
  const bindings: Binding[] = [];
  const declarations: string[] = [];
  const functions: string[] = [];
  const bound = new Map<string, string>();
  const typeOf = (storage: Storage): string =>
    storage === "S" ? precision : storage;

  const bind = (
    resource: Resource,
    key: string,
    storage: Storage,
    packed: boolean,
    write = false,
  ): string => {
    const existing = bound.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const name = `b${bindings.length}`;
    const element = packed ? `vec4<${typeOf(storage)}>` : typeOf(storage);
    declarations.push(
      `@group(0) @binding(${bindings.length}) var<storage, ${write ? "read_write" : "read"}> ${name}: array<${element}>;`,
    );
    bindings.push({ resource, write });
    bound.set(key, name);
    return name;
  };
  const bindValue = (id: number, packed: boolean, write = false): string =>
    bind(
      { type: "value", id },
      `v${id}${packed}${write}`,
      storageOf(plan, id),
      packed,
      write,
    );

  const dataKeys = new Map<Float32Array, number>();
  const data: Shader["data"] = (array, storage, packed) => {
    const index = dataKeys.get(array) ?? dataKeys.size;
    dataKeys.set(array, index);
    return bind(
      { type: "data", data: array, storage },
      `d${index}${packed}`,
      storage,
      packed,
    );
  };

  const mapFunctions = new Map<string, string>();
  const mapped = (map: IndexMap, index: string): string => {
    const key = mapKey(map);
    if (key === "[]") {
      return index;
    }
    let name = mapFunctions.get(key);
    if (name === undefined) {
      name = `m${mapFunctions.size}`;
      mapFunctions.set(key, name);
      functions.push(
        `fn ${name}(i: u32) -> u32 { return ${mapToWgsl(map, "i")}; }`,
      );
    }
    return `${name}(${index})`;
  };

  /** The row value whose raw result `emit` receives, when a chain was folded into this kernel. */
  const folded = step.out === step.source ? -1 : step.source;
  const valueFunctions = new Map<number, string>();
  const read = (ref: Ref, index: string): string => {
    const target = values[ref.v];
    if (target.data !== undefined && target.data.length === 1) {
      return target.dtype === "f"
        ? floatLiteral(target.data[0])
        : `i32(${target.data[0]})`;
    }
    return `${valueFunction(ref.v)}(${mapped(ref.map, index)})`;
  };
  const valueFunction = (id: number): string => {
    const cached = valueFunctions.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const value = values[id];
    const type = value.dtype === "f" ? "f32" : "i32";
    const name = `t${valueFunctions.size}`;
    valueFunctions.set(id, name);
    const declare = (body: string): string => {
      functions.push(`fn ${name}(i: u32) -> ${type} {\n${body}\n}`);
      return name;
    };
    if (id === folded) {
      return declare("return pv;");
    }
    // The value this step writes is the one buffer it must compute, not read.
    if (plan.materialized.has(id) && id !== step.out) {
      const at = mapped(plan.layouts.get(id) ?? [], "i");
      return declare(`return ${type}(${bindValue(id, false)}[${at}]);`);
    }
    const def = value.def;
    if (def === undefined || !isLazy(def)) {
      throw new RangeError(
        `value "${value.name}" has no buffer and cannot be inlined`,
      );
    }
    return declare(lazyBody(def, value.shape, type));
  };

  const lazyBody = (
    def: LazyDef,
    shape: readonly number[],
    type: string,
  ): string => {
    switch (def.kind) {
      case "ew":
        return `return ${EW_OPS[def.op].wgsl(...def.args.map((arg) => read(arg, "i")))};`;
      case "concat": {
        const inner = sizeOf(shape.slice(def.axis + 1));
        const lines = [
          `let along = (i / ${inner}u) % ${shape[def.axis]}u;`,
          `let outer = i / ${inner * shape[def.axis]}u;`,
          `let rest = i % ${inner}u;`,
        ];
        let start = 0;
        def.args.forEach((arg, at) => {
          const extent = arg.shape[def.axis];
          const index = `(outer * ${extent}u + (along - ${start}u)) * ${inner}u + rest`;
          const body = `{ let j = ${index}; return ${read(arg, "j")}; }`;
          lines.push(
            at === def.args.length - 1
              ? body
              : `if (along < ${start + extent}u) ${body}`,
          );
          start += extent;
        });
        return lines.join("\n");
      }
      case "reduce": {
        const count = def.arg.shape[def.arg.shape.length - 1];
        const step =
          def.op === "max"
            ? `acc = max(acc, ${read(def.arg, "j")});`
            : `acc += ${read(def.arg, "j")};`;
        return [
          `var acc: ${type} = ${def.op === "max" ? floatLiteral(-Infinity) : "0.0"};`,
          `for (var k = 0u; k < ${count}u; k++) { let j = i * ${count}u + k; ${step} }`,
          `return acc${def.op === "mean" ? ` / ${count}.0` : ""};`,
        ].join("\n");
      }
      case "gatherElements": {
        const dataWeights = weightsOf(def.data.shape);
        const outWeights = weightsOf(shape);
        const terms = shape.flatMap((dim, axis) =>
          axis === def.axis || dim === 1
            ? []
            : [
                `((i / ${outWeights[axis]}u) % ${dim}u) * ${dataWeights[axis]}u`,
              ],
        );
        return [
          `let picked = ${read(def.index, "i")};`,
          `let along = u32(select(picked, picked + ${def.data.shape[def.axis]}, picked < 0));`,
          `let j = ${[`along * ${dataWeights[def.axis]}u`, ...terms].join(" + ")};`,
          `return ${read(def.data, "j")};`,
        ].join("\n");
      }
      case "softmaxInline": {
        const count = shape[shape.length - 1];
        const scores = Array.from({ length: count }, (_, j) => `s${j}`);
        return [
          `let row = i - i % ${count}u;`,
          ...scores.map(
            (name, j) =>
              `let j${j} = row + ${j}u; let ${name} = ${read(def.x, `j${j}`)};`,
          ),
          `let top = ${scores.reduce((top, name) => `max(${top}, ${name})`)};`,
          `let sum = ${scores.map((name) => `exp(${name} - top)`).join(" + ")};`,
          `return exp(${read(def.x, "i")} - top) / sum;`,
        ].join("\n");
      }
      case "gridSample": {
        const [, channels, height, width] = def.x.shape;
        const [, outH, outW] = def.grid.shape;
        const tap = `tap${functions.length}`;
        const inside =
          def.padding === "zeros"
            ? `if (x < 0.0 || y < 0.0 || x > ${width - 1}.0 || y > ${height - 1}.0) { return 0.0; }`
            : "";
        functions.push(
          [
            `fn ${tap}(plane: u32, x: f32, y: f32) -> f32 {`,
            inside,
            `let j = plane + u32(clamp(y, 0.0, ${height - 1}.0)) * ${width}u + u32(clamp(x, 0.0, ${width - 1}.0));`,
            `return ${read(def.x, "j")};`,
            "}",
          ].join("\n"),
        );
        const unnormalize = (grid: string, size: number): string =>
          def.alignCorners
            ? `(${grid} + 1.0) * ${floatLiteral((size - 1) / 2)}`
            : `((${grid} + 1.0) * ${size}.0 - 1.0) * 0.5`;
        return [
          `let cell = i % ${outH * outW}u;`,
          `let plane = (i / ${outH * outW}u) * ${height * width}u;`,
          `let j = ((i / ${channels * outH * outW}u) * ${outH * outW}u + cell) * 2u;`,
          "let j1 = j + 1u;",
          `let x = ${unnormalize(read(def.grid, "j"), width)};`,
          `let y = ${unnormalize(read(def.grid, "j1"), height)};`,
          "let x0 = floor(x); let y0 = floor(y);",
          "let fx = x - x0; let fy = y - y0;",
          `return ${tap}(plane, x0, y0) * (1.0 - fx) * (1.0 - fy) + ${tap}(plane, x0 + 1.0, y0) * fx * (1.0 - fy)`,
          `  + ${tap}(plane, x0, y0 + 1.0) * (1.0 - fx) * fy + ${tap}(plane, x0 + 1.0, y0 + 1.0) * fx * fy;`,
        ].join("\n");
      }
    }
  };

  const base: Shader["base"] = (dims, strides, offset, index) =>
    mapToWgsl([{ dims, strides, offset }], index);
  const nameOf = (operand: Hot | string): string =>
    typeof operand === "string" ? operand : operand.name;
  const isPacked = (operand: Hot | string): boolean =>
    typeof operand === "string" ? packedData.has(operand) : operand.packed;
  const packedData = new Set<string>();
  const shader: Shader = {
    option: (name, fallback) => kernels[name] ?? fallback,
    stored: (weights) => (precision === "f16" ? roundToHalf(weights) : weights),
    base,
    hot: (ref, inner, pack = true) => {
      if (!plan.materialized.has(ref.v)) {
        return {
          name: "",
          packed: false,
          offset: 0,
          strides: weightsOf(ref.shape),
          shape: ref.shape,
          lazy: (index) => `f32(${read(ref, index)})`,
        };
      }
      const layout = plan.layouts.get(ref.v) ?? [];
      const strided = stridedOver(
        composeMaps(ref.map, values[ref.v].shape, layout),
        ref.shape,
      );
      if (strided === null) {
        throw new RangeError(
          `operand "${values[ref.v].name}" is not a strided buffer`,
        );
      }
      const packed =
        pack &&
        kernels.packed !== "off" &&
        values[ref.v].dtype === "f" &&
        ref.shape[inner] % 4 === 0 &&
        strided.strides[inner] === 1 &&
        strided.offset % 4 === 0 &&
        strided.strides.every(
          (stride, axis) =>
            axis === inner || ref.shape[axis] === 1 || stride % 4 === 0,
        );
      return {
        name: bindValue(ref.v, packed),
        packed,
        offset: strided.offset,
        strides: strided.strides,
        shape: ref.shape,
      };
    },
    data: (array, storage, packed) => {
      const name = data(array, storage, packed);
      if (packed) {
        packedData.add(name);
      }
      return name;
    },
    load4: (operand, index, stride) => {
      const name = nameOf(operand);
      if (typeof operand !== "string" && operand.lazy !== undefined) {
        const { lazy } = operand;
        const lanes = [0, 1, 2, 3].map((lane) =>
          lazy(`${index} + ${lane * stride}u`),
        );
        return `vec4<f32>(${lanes.join(", ")})`;
      }
      if (isPacked(operand)) {
        if (stride !== 1) {
          throw new RangeError(
            "a packed operand is read along its packed axis only",
          );
        }
        return `${name}[(${index}) >> 2u]`;
      }
      const at = (lane: number): string =>
        `f32(${name}[${index}${lane === 0 ? "" : ` + ${lane * stride}u`}])`;
      return `vec4<f32>(${at(0)}, ${at(1)}, ${at(2)}, ${at(3)})`;
    },
    load1: (operand, index) => {
      const name = nameOf(operand);
      if (typeof operand !== "string" && operand.lazy !== undefined) {
        return operand.lazy(index);
      }
      return isPacked(operand)
        ? `f32(${name}[(${index}) >> 2u][(${index}) & 3u])`
        : `f32(${name}[${index}])`;
    },
    dot4: (a, b) =>
      precision === "f16" && kernels.accum === "storage"
        ? `f32(dot(vec4<f16>(${a}), vec4<f16>(${b})))`
        : `dot(vec4<f32>(${a}), vec4<f32>(${b}))`,
  };

  const out = values[step.out];
  /** Buffer position of the output element at flat index `index`. */
  const stored = (index: string): string =>
    mapped(plan.layouts.get(step.out) ?? [], index);
  const outStorage = storageOf(plan, step.out);
  const source = values[step.source];
  const def = source.def;
  if (def === undefined) {
    throw new RangeError(`step for "${source.name}" has nothing to compute`);
  }
  let body: string;
  let invocations: number;
  if (isLazy(def)) {
    const name = bindValue(step.out, false, true);
    invocations = sizeOf(out.shape);
    body = `${name}[${stored("g")}] = ${typeOf(outStorage)}(${valueFunction(step.out)}(g));`;
  } else {
    const row = def as RowDef;
    const kernel = ROW_KERNELS[row.kind](shader, row as never, {
      shape: source.shape,
      bindOut: (id) => bindValue(id, false, true),
      typeOf: (id) => typeOf(storageOf(plan, id)),
      out: step.out,
    });
    ({ body, invocations } = kernel);
    if (row.kind !== "normStats" && row.kind !== "topK") {
      const name = bindValue(step.out, false, true);
      // `emit` returns what was stored, after rounding to the storage type, so a
      // kernel that keeps statistics sees the values its reader will.
      const store = (value: string, index: string): string =>
        `let s = ${typeOf(outStorage)}(${value}); ${name}[${index}] = s; return f32(s);`;
      functions.push(
        row.post === undefined
          ? `fn emit(l: u32, v: f32) -> f32 { ${store("v", stored("l"))} }`
          : [
              "fn emit(l: u32, v: f32) -> f32 {",
              "pv = v;",
              `let o = ${mapped(row.post.toFinal, "l")};`,
              store(`${valueFunction(step.out)}(o)`, stored("o")),
              "}",
            ].join("\n"),
      );
    }
  }

  const workgroup = Number(kernels.workgroupSize ?? "64");
  const groups = Math.ceil(invocations / workgroup);
  const columns =
    groups <= MAX_DISPATCH ? groups : Math.ceil(Math.sqrt(groups));
  const rows = Math.ceil(groups / columns);
  const code = [
    precision === "f16" ? "enable f16;" : "",
    ...declarations,
    "var<private> pv: f32;",
    WGSL_PRELUDE,
    ...functions,
    `@compute @workgroup_size(${workgroup})`,
    "fn main(@builtin(global_invocation_id) id: vec3<u32>) {",
    `let g = id.x + id.y * ${columns * workgroup}u;`,
    `if (g >= ${invocations}u) { return; }`,
    body,
    "}",
  ].join("\n");
  return { code, bindings, dispatch: [columns, rows] };
};
