import { TOLERANCE } from "../consts";
import { encodeSteps, readBuffer, runSteps } from "../device";
import { compare } from "../numeric";
import type {
  Bench,
  ComputeStep,
  Env,
  LabParams,
  Precision,
  Shapes,
  Verdict,
} from "../types";

/** What is known before any device work: enough to decide which variants exist. */
export type Plan = { shapes: Shapes; shaderF16: boolean };

/** The shipping weights are fp16, so f16 storage is the centre wherever the device has it. */
export const bestPrecision = (plan: Plan): Precision =>
  plan.shaderF16 ? "f16-store" : "f32";

export const allPrecisions = (plan: Plan): Precision[] =>
  plan.shaderF16 ? ["f32", "f16-store", "f16"] : ["f32"];

export const workgroupTag = ([x, y]: [number, number]): string => `wg${x}x${y}`;

export const stepsBench = (
  env: Env,
  options: {
    steps: ComputeStep[];
    /** Run once before the first timed step, for kernels that consume an earlier pass. */
    prepare?: ComputeStep[];
    check: () => Promise<Verdict>;
    macs?: number;
    params?: LabParams;
  },
): Bench => ({
  encode: encodeSteps(options.steps),
  verify: async () => {
    if (options.prepare) runSteps(env, options.prepare);
    runSteps(env, options.steps);
    return options.check();
  },
  macs: options.macs,
  params: options.params,
});

export const checkBuffer = async (
  env: Env,
  buffer: GPUBuffer,
  precision: Precision,
  indices: number[],
  expected: ArrayLike<number>,
  tolerance = TOLERANCE[precision],
): Promise<Verdict> => {
  const actual = await readBuffer(env, buffer, precision);
  return compare(
    indices.map((index) => actual[index] ?? NaN),
    expected,
    tolerance,
  );
};
