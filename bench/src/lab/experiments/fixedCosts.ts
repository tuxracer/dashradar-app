import {
  COMPLETION_SIGNAL_ROUNDS,
  FIXED_COST_COUNTS,
  TIMED_BATCHES,
} from "../consts";
import {
  createComputeStep,
  readRanges,
  stampWrites,
  timeBatch,
} from "../device";
import { compare, randomArray, sampleIndices } from "../numeric";
import type {
  Bench,
  ComputeStep,
  Env,
  Precision,
  Timing,
  VariantDef,
} from "../types";
import { copyPass, COUNTER_WGSL } from "../wgsl/misc";
import { checkBuffer, stepsBench, type Plan } from "./shared";

const GROUP = "fixed-cost";
const COUNTER_BYTES = 4;

const counterBuffer = (env: Env, key: string): GPUBuffer =>
  env.pool.scratch(`counter:${key}`, 1, "f32");

const counterStep = (env: Env, key: string): Promise<ComputeStep> =>
  createComputeStep(env, {
    label: `${GROUP}/counter`,
    precision: "f32",
    bindings: [
      {
        kind: "storage",
        name: "counter",
        type: "array<u32>",
        buffer: counterBuffer(env, key),
        writable: true,
      },
    ],
    body: COUNTER_WGSL,
    dispatch: [1, 1, 1],
  });

const readCounter = async (env: Env, key: string): Promise<number> => {
  const [bytes] = await readRanges(env, counterBuffer(env, key), [
    { offset: 0, size: COUNTER_BYTES },
  ]);
  return new Uint32Array(bytes ?? new ArrayBuffer(COUNTER_BYTES))[0] ?? NaN;
};

const resetCounter = (env: Env, key: string): void => {
  env.device.queue.writeBuffer(counterBuffer(env, key), 0, new Uint32Array(1));
};

const medianTiming = (samples: Timing[]): Timing => {
  const middle = (values: number[]): number | undefined =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return {
    wallMs: middle(samples.map((sample) => sample.wallMs)) ?? NaN,
    gpuMs: middle(
      samples.flatMap((s) => (s.gpuMs === undefined ? [] : [s.gpuMs])),
    ),
  };
};

type Structure = "passes" | "dispatches" | "rebinding" | "submits";

const STRUCTURE_TEXT: Record<Structure, string> = {
  passes: "compute passes of one dispatch each, all in one submit",
  dispatches: "dispatches in one compute pass, same pipeline and bind group",
  rebinding:
    "dispatches in one compute pass, switching pipeline and bind group before each",
  submits: "separate submits of one pass each, awaited once at the end",
};

/**
 * K one-invocation dispatches arranged four ways. Per-run time is the total
 * over K, so the K=1 row is the cost of a round trip and the slope from 50 to
 * 200 is the marginal cost of a pass, a dispatch, a state change or a submit.
 */
const structureVariant = (structure: Structure, count: number): VariantDef => ({
  id: `${GROUP}/${structure}/k${count}`,
  group: GROUP,
  description: `${count} near-empty ${STRUCTURE_TEXT[structure]}.`,
  params: { structure, count },
  quick: true,
  build: async (env) => {
    const first = await counterStep(env, "a");
    const second = await counterStep(env, "b");
    const stepAt = (index: number): ComputeStep =>
      structure === "rebinding" && index % 2 === 1 ? second : first;
    const dispatch = (pass: GPUComputePassEncoder, index: number): void => {
      const step = stepAt(index);
      pass.setPipeline(step.pipeline);
      pass.setBindGroup(0, step.bindGroup);
      pass.dispatchWorkgroups(1);
    };

    // `reps` is the dispatch count here, so the shared batch timer divides by K.
    const encode: Bench["encode"] = (encoder, reps, stamps) => {
      if (structure === "passes") {
        for (let i = 0; i < reps; i++) {
          const pass = encoder.beginComputePass({
            timestampWrites: stampWrites(stamps, i === 0, i === reps - 1),
          });
          dispatch(pass, i);
          pass.end();
        }
        return;
      }
      const pass = encoder.beginComputePass({
        timestampWrites: stampWrites(stamps, true, true),
      });
      if (structure === "dispatches") {
        pass.setPipeline(first.pipeline);
        pass.setBindGroup(0, first.bindGroup);
        for (let i = 0; i < reps; i++) pass.dispatchWorkgroups(1);
      } else {
        for (let i = 0; i < reps; i++) dispatch(pass, i);
      }
      pass.end();
    };

    const submitEach = async (): Promise<Timing> => {
      const { device, readback, sentinel } = env;
      const buffers: GPUCommandBuffer[] = [];
      for (let i = 0; i < count; i++) {
        const encoder = device.createCommandEncoder();
        encode(encoder, 1, null);
        if (i === count - 1) {
          encoder.copyBufferToBuffer(sentinel, 0, readback, 0, readback.size);
        }
        buffers.push(encoder.finish());
      }
      const start = performance.now();
      for (const buffer of buffers) device.queue.submit([buffer]);
      await readback.mapAsync(GPUMapMode.READ);
      const wallMs = (performance.now() - start) / count;
      readback.unmap();
      return { wallMs };
    };
    const once = (): Promise<Timing> =>
      structure === "submits" ? submitEach() : timeBatch(env, encode, count);

    return {
      encode,
      verify: async () => {
        resetCounter(env, "a");
        resetCounter(env, "b");
        await once();
        const total =
          (await readCounter(env, "a")) + (await readCounter(env, "b"));
        return compare([total], [count], 0);
      },
      measure: async () => {
        const samples: Timing[] = [];
        for (let i = 0; i < TIMED_BATCHES; i++) samples.push(await once());
        return medianTiming(samples);
      },
      params: { note: "wallMsPerRun is the batch total divided by count" },
    };
  },
});

type Signal = "on-submitted-work-done" | "map-16-bytes";

/** How long the browser takes to tell the page a trivial submit has finished, by each route. */
const signalVariant = (signal: Signal): VariantDef => ({
  id: `${GROUP}/await/${signal}`,
  group: GROUP,
  description:
    signal === "map-16-bytes"
      ? "One trivial submit awaited by mapping a 16-byte readback buffer."
      : "One trivial submit awaited with onSubmittedWorkDone.",
  params: { signal, rounds: COMPLETION_SIGNAL_ROUNDS },
  quick: true,
  build: async (env) => {
    const { device, readback, sentinel } = env;
    const step = await counterStep(env, "a");
    const round = async (): Promise<void> => {
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(step.pipeline);
      pass.setBindGroup(0, step.bindGroup);
      pass.dispatchWorkgroups(1);
      pass.end();
      if (signal === "map-16-bytes") {
        encoder.copyBufferToBuffer(sentinel, 0, readback, 0, readback.size);
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        readback.unmap();
      } else {
        device.queue.submit([encoder.finish()]);
        await device.queue.onSubmittedWorkDone();
      }
    };
    return {
      encode: () => undefined,
      verify: async () => {
        resetCounter(env, "a");
        await round();
        return compare([await readCounter(env, "a")], [1], 0);
      },
      measure: async () => {
        const start = performance.now();
        for (let i = 0; i < COMPLETION_SIGNAL_ROUNDS; i++) await round();
        return {
          wallMs: (performance.now() - start) / COMPLETION_SIGNAL_ROUNDS,
        };
      },
    };
  },
});

type CopyKind = "compute" | "copy-buffer-to-buffer";

/** Moves as many elements as the widest activation in the model, to show raw bandwidth. */
const copyVariant = (
  rows: number,
  cols: number,
  kind: CopyKind,
  precision: Precision,
): VariantDef => {
  const group = `memory-copy-${rows}x${cols}`;
  const count = rows * cols;
  return {
    id: `${group}/${kind}/${precision}`,
    group,
    description:
      kind === "compute"
        ? `A compute shader copying ${rows}x${cols} ${precision} elements, one vec4 per invocation.`
        : `copyBufferToBuffer over ${rows}x${cols} ${precision} elements, with no shader involved.`,
    params: { kind, precision, rows, cols },
    quick: true,
    build: async (env) => {
      const { pool } = env;
      const x = pool.tensor(`copy:x`, precision, () =>
        randomArray("copy:x", count, 1),
      );
      const y = pool.scratch("copy:y", count, precision);
      const indices = sampleIndices(count);
      const check = () =>
        checkBuffer(
          env,
          y,
          precision,
          indices,
          indices.map((i) => x.values[i] ?? NaN),
          0,
        );
      const bytesMoved = 2 * y.size;
      if (kind === "copy-buffer-to-buffer") {
        const encode: Bench["encode"] = (encoder, reps) => {
          for (let i = 0; i < reps; i++) {
            encoder.copyBufferToBuffer(x.buffer, 0, y, 0, y.size);
          }
        };
        return {
          encode,
          verify: async () => {
            const encoder = env.device.createCommandEncoder();
            encode(encoder, 1, null);
            env.device.queue.submit([encoder.finish()]);
            return check();
          },
          bytesMoved,
        };
      }
      const type = "array<vec4<st>>";
      const step = await createComputeStep(env, {
        label: group,
        precision,
        bindings: [
          { kind: "storage", name: "x", type, buffer: x.buffer },
          { kind: "storage", name: "y", type, buffer: y, writable: true },
        ],
        body: copyPass(rows, cols / 4),
        dispatch: [Math.ceil(cols / 4 / 8), Math.ceil(rows / 8), 1],
      });
      return { ...stepsBench(env, { steps: [step], check }), bytesMoved };
    },
  };
};

export const fixedCostVariants = (plan: Plan): VariantDef[] => {
  const structures: Structure[] = [
    "passes",
    "dispatches",
    "rebinding",
    "submits",
  ];
  const { tokens, hidden } = plan.shapes;
  return [
    ...structures.flatMap((structure) =>
      FIXED_COST_COUNTS.map((count) => structureVariant(structure, count)),
    ),
    signalVariant("on-submitted-work-done"),
    signalVariant("map-16-bytes"),
    copyVariant(tokens, hidden, "compute", "f32"),
    ...(plan.shaderF16 ? [copyVariant(tokens, hidden, "compute", "f16")] : []),
    copyVariant(tokens, hidden, "copy-buffer-to-buffer", "f32"),
  ];
};
