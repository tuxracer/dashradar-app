import { convRunsAlongWidth, isLazy } from "../graph";
import type { Def, Graph, LinearDef, Post, Ref, RowDef, Value } from "../graph";
import {
  composeMaps,
  invertMap,
  mapKey,
  sizeOf,
  sliceMap,
  stridedOver,
  transposeMap,
  weightsOf,
} from "../indexMap";
import type { IndexMap } from "../indexMap";
import {
  MAX_INLINE_SOFTMAX,
  MAX_LAZY_OPERAND_COST,
  MAX_LAZY_OPERAND_READS,
  MAX_POST_REGION,
  MAX_REPEATED_INLINE_COST,
  MAX_SHARED_INLINE_COST,
} from "./consts";
import type { Fusions, Plan, Step, StepKind } from "./types";

export * from "./consts";
export * from "./types";

/** Every ref a def reads, in a fixed order that `setRefs` writes back in. */
export const refsOf = (def: Def): Ref[] => {
  switch (def.kind) {
    case "ew":
    case "concat":
      return def.args;
    case "reduce":
      return [def.arg];
    case "gridSample":
      return [def.x, def.grid];
    case "gatherElements":
      return [def.data, def.index];
    case "softmaxInline":
      return [def.x];
    case "matmul":
      return [def.a, def.b];
    case "softmaxMatmul":
      return [def.scores, def.v];
    case "attention":
      return [def.q, def.k, def.v];
    case "extra":
      return [];
    default:
      return [def.x];
  }
};

const setRefs = (def: Def, refs: Ref[]): void => {
  switch (def.kind) {
    case "ew":
    case "concat":
      def.args = refs;
      break;
    case "reduce":
      [def.arg] = refs;
      break;
    case "gridSample":
      [def.x, def.grid] = refs;
      break;
    case "gatherElements":
      [def.data, def.index] = refs;
      break;
    case "softmaxInline":
      [def.x] = refs;
      break;
    case "matmul":
      [def.a, def.b] = refs;
      break;
    case "softmaxMatmul":
      [def.scores, def.v] = refs;
      break;
    case "attention":
      [def.q, def.k, def.v] = refs;
      break;
    case "extra":
      break;
    default:
      [def.x] = refs;
  }
};

/** How many times per output element a lazy def reads each of its refs. */
const readsPerElement = (def: Def): number[] => {
  if (def.kind === "gridSample") {
    return [4, 2];
  }
  if (def.kind === "reduce") {
    return [def.arg.shape[def.arg.shape.length - 1]];
  }
  if (def.kind === "softmaxInline") {
    return [def.x.shape[def.x.shape.length - 1] + 1];
  }
  return refsOf(def).map(() => 1);
};

/** Roughly how many operand elements a row kernel loads over the whole dispatch. */
const operandReads = (def: RowDef): number => {
  const [first, second] = refsOf(def);
  switch (def.kind) {
    case "linear":
      return sizeOf(first.shape) * def.outputs;
    case "conv":
      return (
        sizeOf(first.shape) *
        def.weightDims[0] *
        def.weightDims[2] *
        def.weightDims[3]
      );
    case "matmul":
    case "softmaxMatmul":
    case "attention":
      return sizeOf(first.shape) * second.shape[second.shape.length - 1];
    case "topK":
      return sizeOf(first.shape) * first.shape[first.shape.length - 1];
    default:
      return sizeOf(first.shape) * 3;
  }
};

/** For each ref of a row def, the axis its kernel's inner loop runs along. */
const innerAxes = (def: RowDef): number[] => {
  const [first] = refsOf(def);
  const last = first.shape.length - 1;
  switch (def.kind) {
    case "conv":
      return [convRunsAlongWidth(def) ? 3 : 1];
    case "matmul":
      return [last, last - 1];
    case "softmaxMatmul":
      return [last, last];
    case "attention":
      return [last, last - 1, last];
    default:
      return [last];
  }
};

const isRow = (def: Def | undefined): def is RowDef =>
  def !== undefined && !isLazy(def) && def.kind !== "extra";

const isIdentity = (map: IndexMap): boolean => mapKey(map) === "[]";

/**
 * Decide which values get a dispatch. Every fusion here is a rewrite of defs
 * and refs; what survives as a buffer falls out of who still reads what.
 */
export const planGraph = (graph: Graph, fusions: Fusions): Plan => {
  const { values } = graph;
  /** Position in the schedule; values made by a fusion slot in between the originals. */
  const order: number[] = values.map((value) => value.id);
  const add = (
    name: string,
    shape: number[],
    def: Def,
    at: number,
    dtype: Value["dtype"] = "f",
  ): Value => {
    const value: Value = {
      id: values.length,
      name,
      shape,
      dtype,
      def,
      nodes: 0,
    };
    values.push(value);
    order.push(at);
    return value;
  };

  const resolve = (ref: Ref): Ref => {
    let current = ref;
    for (;;) {
      const target = values[current.v];
      const def = target.def;
      if (
        def?.kind !== "ew" ||
        def.op !== "id" ||
        def.view === undefined ||
        (def.view === "view" && !fusions.views)
      ) {
        return current;
      }
      const [inner] = def.args;
      current = {
        v: inner.v,
        map: composeMaps(current.map, target.shape, inner.map),
        shape: current.shape,
        via: [...(current.via ?? []), target.id, ...(inner.via ?? [])],
      };
    }
  };
  const collapse = (): void => {
    for (const value of values) {
      if (value.def !== undefined) {
        setRefs(value.def, refsOf(value.def).map(resolve));
      }
    }
  };

  const dependencies = (value: Value): number[] => {
    const { def } = value;
    if (def === undefined) {
      return [];
    }
    const ids = refsOf(def).map((ref) => ref.v);
    if (def.kind === "linear" && def.norm !== undefined) {
      ids.push(def.norm.stats);
    }
    if (def.kind === "extra") {
      ids.push(def.of);
    }
    return ids;
  };
  /** Live values and, for each, the values that read it (once per ref). */
  const liveness = (): {
    live: Set<number>;
    readers: Map<number, number[]>;
  } => {
    const live = new Set<number>();
    const readers = new Map<number, number[]>();
    const stack = [...graph.outputs];
    while (stack.length > 0) {
      const id = stack.pop() as number;
      if (live.has(id)) {
        continue;
      }
      live.add(id);
      for (const dependency of dependencies(values[id])) {
        readers.set(dependency, [...(readers.get(dependency) ?? []), id]);
        stack.push(dependency);
      }
    }
    return { live, readers };
  };

  const scalarOf = (ref: Ref): number | undefined => {
    const { data } = values[ref.v];
    return data !== undefined && data.length === 1 ? data[0] : undefined;
  };

  collapse();

  if (fusions.elementwise) {
    // A Where whose condition is a constant mask of one value is a plain copy.
    for (const value of values) {
      const { def } = value;
      if (def?.kind !== "ew" || def.op !== "where") {
        continue;
      }
      const mask = values[def.args[0].v].data;
      if (mask === undefined) {
        continue;
      }
      const allSet = mask.every((flag) => flag !== 0);
      if (allSet || mask.every((flag) => flag === 0)) {
        value.def = {
          kind: "ew",
          op: "id",
          args: [def.args[allSet ? 1 : 2]],
          view: "view",
        };
      }
    }
    collapse();
  }

  if (fusions.matmulScale) {
    const { live, readers } = liveness();
    for (const value of values) {
      const { def } = value;
      if (def?.kind !== "matmul" || !live.has(value.id)) {
        continue;
      }
      const peel = (operand: Ref): Ref => {
        const scaled = values[operand.v];
        const inner = scaled.def;
        if (
          inner?.kind !== "ew" ||
          (inner.op !== "mul" && inner.op !== "div") ||
          readers.get(scaled.id)?.length !== 1
        ) {
          return operand;
        }
        const factors = inner.args.map(scalarOf);
        const at =
          factors[1] !== undefined
            ? 1
            : inner.op === "mul" && factors[0] !== undefined
              ? 0
              : -1;
        if (at < 0) {
          return operand;
        }
        const factor = factors[at] as number;
        def.alpha *= inner.op === "mul" ? factor : 1 / factor;
        const kept = inner.args[1 - at];
        return peel({
          v: kept.v,
          map: composeMaps(operand.map, scaled.shape, kept.map),
          shape: operand.shape,
          via: [...(operand.via ?? []), scaled.id, ...(kept.via ?? [])],
        });
      };
      def.a = peel(def.a);
      def.b = peel(def.b);
    }
  }

  if (fusions.attention) {
    const { live, readers } = liveness();
    for (const value of values) {
      const { def } = value;
      if (def?.kind !== "matmul" || !live.has(value.id)) {
        continue;
      }
      const scores = values[def.a.v];
      if (
        scores.def?.kind === "softmax" &&
        isIdentity(def.a.map) &&
        readers.get(scores.id)?.length === 1 &&
        !graph.outputs.includes(scores.id)
      ) {
        value.def = {
          kind: "softmaxMatmul",
          scores: { ...scores.def.x, shape: def.a.shape, via: [scores.id] },
          v: def.b,
          alpha: def.alpha,
        };
      }
    }
  }

  if (fusions.elementwise) {
    // A softmax over a handful of elements is cheaper recomputed by its reader
    // than dispatched: the deformable attention weights are two per row.
    const { live } = liveness();
    for (const value of values) {
      const { def } = value;
      if (
        def?.kind === "softmax" &&
        live.has(value.id) &&
        def.x.shape[def.x.shape.length - 1] <= MAX_INLINE_SOFTMAX
      ) {
        value.def = { kind: "softmaxInline", x: def.x };
      }
    }
  }

  if (fusions.attention && fusions.attentionScores) {
    const { live, readers } = liveness();
    for (const value of values) {
      const { def } = value;
      if (def?.kind !== "softmaxMatmul" || !live.has(value.id)) {
        continue;
      }
      const scores = values[def.scores.v];
      const rank = def.v.shape.length;
      if (
        scores.def?.kind === "matmul" &&
        isIdentity(def.scores.map) &&
        readers.get(scores.id)?.length === 1 &&
        !graph.outputs.includes(scores.id) &&
        scores.def.a.shape[rank - 1] % 4 === 0 &&
        def.v.shape[rank - 1] % 4 === 0
      ) {
        value.def = {
          kind: "attention",
          // The softmax and score values vanish; `via` keeps them in the node count.
          q: {
            ...scores.def.a,
            via: [
              ...(scores.def.a.via ?? []),
              ...(def.scores.via ?? []),
              scores.id,
            ],
          },
          k: scores.def.b,
          v: def.v,
          scale: scores.def.alpha,
          alpha: def.alpha,
        };
      }
    }
  }

  /**
   * The elementwise chain after row value `start` that one kernel can absorb:
   * the furthest value every path from `start` runs into, reached only through
   * elementwise nodes nobody else reads, in a frame that is a reordering of
   * `start`'s own.
   */
  const findPost = (
    start: Value,
    readers: Map<number, number[]>,
  ): (Post & { absorbed: number[] }) | undefined => {
    const region: number[] = [];
    const queue = [start.id];
    while (queue.length > 0 && region.length < MAX_POST_REGION) {
      for (const reader of readers.get(queue.shift() as number) ?? []) {
        const def = values[reader].def;
        if (
          def?.kind === "ew" &&
          def.view === undefined &&
          !region.includes(reader)
        ) {
          region.push(reader);
          queue.push(reader);
        }
      }
    }
    const inRegion = new Set([start.id, ...region]);
    const candidates = [...region].sort((a, b) => order[b] - order[a]);
    for (const final of candidates) {
      const between = new Set<number>();
      const stack = [final];
      while (stack.length > 0) {
        const id = stack.pop() as number;
        if (between.has(id) || !inRegion.has(id)) {
          continue;
        }
        between.add(id);
        if (id !== start.id) {
          stack.push(...dependencies(values[id]));
        }
      }
      const inner = [...between].filter((id) => id !== final);
      const closed = inner.every(
        (id) =>
          !graph.outputs.includes(id) &&
          (readers.get(id) ?? []).every((reader) => between.has(reader)),
      );
      if (!between.has(start.id) || !closed) {
        continue;
      }
      const toStart = new Map<number, IndexMap>([[start.id, []]]);
      const sorted = [...between].sort((a, b) => order[a] - order[b]);
      const consistent = sorted.every((id) => {
        if (id === start.id) {
          return true;
        }
        const maps = refsOf(values[id].def as Def)
          .filter((ref) => between.has(ref.v))
          .map((ref) => {
            const below = toStart.get(ref.v);
            return below && composeMaps(ref.map, values[ref.v].shape, below);
          });
        const [first] = maps;
        if (
          first === undefined ||
          maps.some((map) => !map || mapKey(map) !== mapKey(first))
        ) {
          return false;
        }
        toStart.set(id, first);
        return true;
      });
      const toFinal = consistent
        ? invertMap(toStart.get(final) as IndexMap)
        : null;
      if (
        toFinal !== null &&
        sizeOf(values[final].shape) === sizeOf(start.shape)
      ) {
        return { final, toFinal, absorbed: inner };
      }
    }
    return undefined;
  };

  if (fusions.linearMerge) {
    const { live, readers } = liveness();
    const groups = new Map<string, Value[]>();
    for (const value of values) {
      const { def } = value;
      if (
        def?.kind !== "linear" ||
        !live.has(value.id) ||
        graph.outputs.includes(value.id)
      ) {
        continue;
      }
      // A linear whose activation would fold into it is worth more left alone:
      // stacked, the activation needs a dispatch of its own.
      const post = fusions.post ? findPost(value, readers) : undefined;
      if (
        post !== undefined &&
        (readers.get(post.final) ?? []).some((reader) =>
          isRow(values[reader].def),
        )
      ) {
        continue;
      }
      const key = `${def.x.v}|${mapKey(def.x.map)}|${def.x.shape.join()}`;
      groups.set(key, [...(groups.get(key) ?? []), value]);
    }
    for (const members of groups.values()) {
      if (members.length < 2) {
        continue;
      }
      const defs = members.map((member) => member.def as LinearDef);
      const [{ inputs, x }] = defs;
      const outputs = defs.reduce((sum, def) => sum + def.outputs, 0);
      const weight = new Float32Array(outputs * inputs);
      const bias = new Float32Array(outputs);
      let row = 0;
      const offsets = defs.map((def) => {
        weight.set(def.weight, row * inputs);
        bias.set(def.bias ?? [], row);
        row += def.outputs;
        return row - def.outputs;
      });
      const shape = [...x.shape.slice(0, -1), outputs];
      const merged = add(
        members.map((member) => member.name).join("+"),
        shape,
        { kind: "linear", x, weight, bias, inputs, outputs },
        Math.min(...members.map((member) => order[member.id])) - 0.5,
      );
      merged.nodes = members.reduce((sum, member) => sum + member.nodes, 0);
      members.forEach((member, at) => {
        const part = [...shape.slice(0, -1), defs[at].outputs];
        member.nodes = 0;
        member.def = {
          kind: "ew",
          op: "id",
          view: "view",
          args: [
            {
              v: merged.id,
              map: sliceMap(
                shape,
                shape.length - 1,
                offsets[at],
                1,
                defs[at].outputs,
              ),
              shape: part,
            },
          ],
        };
      });
    }
    collapse();
  }

  if (fusions.normFold) {
    const { live, readers } = liveness();
    for (const value of [...values]) {
      const { def } = value;
      if (
        def?.kind !== "layerNorm" ||
        !live.has(value.id) ||
        graph.outputs.includes(value.id)
      ) {
        continue;
      }
      const width = def.gamma.length;
      const linears = (readers.get(value.id) ?? []).map(
        (reader) => values[reader].def,
      );
      const foldable = linears.every(
        (reader) =>
          reader?.kind === "linear" &&
          reader.norm === undefined &&
          reader.inputs === width &&
          reader.x.v === value.id &&
          isIdentity(reader.x.map),
      );
      if (!foldable || linears.length === 0) {
        continue;
      }
      const stats = add(
        `${value.name}/stats`,
        [sizeOf(value.shape) / width, 2],
        { kind: "normStats", x: def.x, epsilon: def.epsilon },
        order[value.id],
      );
      stats.nodes = value.nodes;
      for (const reader of new Set(linears)) {
        const linear = reader as LinearDef;
        linear.x = {
          ...def.x,
          shape: linear.x.shape,
          via: [...(linear.x.via ?? []), ...(def.x.via ?? [])],
        };
        linear.norm = { stats: stats.id, gamma: def.gamma, beta: def.beta };
      }
    }
  }

  /** Values swallowed by a post chain, and the row value behind each chain's result. */
  const absorbed = new Set<number>();
  const producer = new Map<number, number>();
  if (fusions.post) {
    const { live, readers } = liveness();
    for (const value of values) {
      const { def } = value;
      if (
        !isRow(def) ||
        def.kind === "topK" ||
        def.kind === "normStats" ||
        !live.has(value.id) ||
        graph.outputs.includes(value.id)
      ) {
        continue;
      }
      const post = findPost(value, readers);
      if (post !== undefined) {
        def.post = { final: post.final, toFinal: post.toFinal };
        producer.set(post.final, value.id);
        absorbed.add(value.id);
        post.absorbed.forEach((id) => absorbed.add(id));
      }
    }
  }

  if (fusions.statsInline) {
    const { live } = liveness();
    for (const stats of values) {
      const { def } = stats;
      if (
        def?.kind !== "normStats" ||
        !live.has(stats.id) ||
        !isIdentity(def.x.map)
      ) {
        continue;
      }
      const writerId = producer.get(def.x.v) ?? def.x.v;
      const writer = values[writerId].def;
      if (
        writer?.kind === "linear" &&
        writer.rowStats === undefined &&
        writer.outputs === def.x.shape[def.x.shape.length - 1] &&
        (writer.post === undefined || isIdentity(writer.post.toFinal))
      ) {
        writer.rowStats = { value: stats.id, epsilon: def.epsilon };
        stats.def = { kind: "extra", of: writerId };
      }
    }
  }

  const { live, readers } = liveness();
  const sorted = [...live].sort((a, b) => order[a] - order[b]);
  // Operands of row kernels. A heavy kernel needs each as a buffer; a light one
  // may compute a cheap operand as it reads it.
  const hot = new Set<number>();
  const warm = new Set<number>();
  for (const id of sorted) {
    const { def } = values[id];
    if (isRow(def)) {
      const light =
        fusions.elementwise && operandReads(def) <= MAX_LAZY_OPERAND_READS;
      refsOf(def).forEach((ref) => (light ? warm : hot).add(ref.v));
    }
  }
  const outputs = graph.outputs
    .map((id) => resolve({ v: id, map: [], shape: values[id].shape }))
    .map((ref, at) => (isIdentity(ref.map) ? ref.v : graph.outputs[at]));
  const materialized = new Set<number>();
  const cost = new Map<number, number>();
  for (const id of sorted) {
    const value = values[id];
    const { def } = value;
    if (value.data !== undefined || value.isInput || def === undefined) {
      materialized.add(id);
      continue;
    }
    if (absorbed.has(id) && !producer.has(id)) {
      continue;
    }
    if (producer.has(id) || !isLazy(def)) {
      materialized.add(id);
      continue;
    }
    const reads = readsPerElement(def);
    const own = refsOf(def).reduce(
      (sum, ref, at) =>
        sum +
        reads[at] * (materialized.has(ref.v) ? 1 : (cost.get(ref.v) ?? 1)),
      1,
    );
    cost.set(id, own);
    const consumers = readers.get(id) ?? [];
    const repeated = consumers.some((reader) => {
      const readerDef = values[reader].def as Def;
      return (
        readerDef.kind === "gridSample" &&
        refsOf(readerDef).some((ref) => ref.v === id)
      );
    });
    if (
      !fusions.elementwise ||
      outputs.includes(id) ||
      hot.has(id) ||
      (warm.has(id) && own > MAX_LAZY_OPERAND_COST) ||
      (consumers.length > 1 && own > MAX_SHARED_INLINE_COST) ||
      (repeated && own > MAX_REPEATED_INLINE_COST)
    ) {
      materialized.add(id);
    }
  }

  // Pick the order each buffer is stored in. A row kernel's inner loop wants its
  // operand contiguous along the loop axis, so a value read that way through a
  // transpose is better written transposed in the first place.
  const layouts = new Map<number, IndexMap>();
  const stored = (ref: Ref, layout: IndexMap): IndexMap =>
    composeMaps(ref.map, values[ref.v].shape, layout);
  const uses = new Map<number, { ref: Ref; inner: number; weight: number }[]>();
  for (const id of sorted) {
    const { def } = values[id];
    if (!isRow(def)) {
      continue;
    }
    const inner = innerAxes(def);
    refsOf(def).forEach((ref, at) => {
      if (materialized.has(ref.v)) {
        const use = { ref, inner: inner[at], weight: operandReads(def) };
        uses.set(ref.v, [...(uses.get(ref.v) ?? []), use]);
      }
    });
  }
  for (const [id, readersOf] of fusions.views ? uses : []) {
    const target = values[id];
    const writer = values[producer.get(id) ?? id].def;
    if (
      target.data !== undefined ||
      target.isInput ||
      outputs.includes(id) ||
      writer === undefined ||
      writer.kind === "normStats" ||
      writer.kind === "topK" ||
      writer.kind === "extra"
    ) {
      continue;
    }
    const score = (layout: IndexMap): number =>
      readersOf.reduce((sum, { ref, inner, weight }) => {
        const strided = stridedOver(stored(ref, layout), ref.shape);
        if (strided === null) {
          return sum - weight;
        }
        return strided.strides[inner] === 1 ? sum + weight : sum;
      }, 0);
    // Two ways to suit a reader: store the value in that reader's own order
    // with its loop axis last, or just move the axis it strides along last.
    const weights = weightsOf(target.shape);
    const candidates = readersOf.flatMap(({ ref, inner }) => {
      const axes = ref.shape
        .map((_, axis) => axis)
        .filter((axis) => axis !== inner);
      const inReaderOrder = composeMaps(
        transposeMap(ref.shape, [...axes, inner]),
        ref.shape,
        ref.map,
      );
      const stride = stridedOver(ref.map, ref.shape)?.strides[inner];
      const along = target.shape.findIndex(
        (dim, axis) => dim > 1 && weights[axis] === stride,
      );
      const rest = target.shape
        .map((_, axis) => axis)
        .filter((axis) => axis !== along);
      const axisLast =
        along < 0 ? [] : [transposeMap(target.shape, [...rest, along])];
      return [inReaderOrder, ...axisLast]
        .map(invertMap)
        .filter((layout) => layout !== null);
    });
    let best: IndexMap = [];
    let bestScore = score(best);
    for (const layout of candidates) {
      if (score(layout) > bestScore) {
        best = layout;
        bestScore = score(layout);
      }
    }
    if (best.length > 0) {
      layouts.set(id, best);
    }
  }

  // Whatever is still not one strided read gets copied out first.
  for (const id of sorted) {
    const { def } = values[id];
    if (!isRow(def)) {
      continue;
    }
    setRefs(
      def,
      refsOf(def).map((ref) => {
        if (
          !materialized.has(ref.v) ||
          stridedOver(stored(ref, layouts.get(ref.v) ?? []), ref.shape) !== null
        ) {
          return ref;
        }
        const copy = add(
          `${values[ref.v].name}/copy`,
          [...ref.shape],
          { kind: "ew", op: "id", args: [ref] },
          order[id] - 0.25,
          values[ref.v].dtype,
        );
        materialized.add(copy.id);
        live.add(copy.id);
        return { v: copy.id, map: [], shape: ref.shape };
      }),
    );
  }

  const countNodes = (root: number, source: number): number => {
    const seen = new Set<number>();
    const visit = (id: number): void => {
      if (seen.has(id)) {
        return;
      }
      seen.add(id);
      const { def } = values[id];
      if (def === undefined) {
        return;
      }
      for (const ref of refsOf(def)) {
        ref.via?.forEach((hop) => seen.add(hop));
        if (!materialized.has(ref.v)) {
          visit(ref.v);
        }
      }
    };
    visit(root);
    visit(source);
    return [...seen].reduce((sum, id) => sum + values[id].nodes, 0);
  };
  const steps: Step[] = [...live]
    .filter((id) => materialized.has(id))
    .sort((a, b) => order[a] - order[b])
    .flatMap((id): Step[] => {
      const value = values[id];
      if (
        value.data !== undefined ||
        value.isInput ||
        value.def === undefined
      ) {
        return [];
      }
      const source = producer.get(id) ?? id;
      const def = values[source].def as Def;
      if (def.kind === "extra") {
        return [];
      }
      const kind: StepKind = isLazy(def) ? "map" : def.kind;
      return [{ kind, source, out: id, nodes: countNodes(id, source) }];
    });
  return { graph, steps, materialized, outputs, layouts };
};
