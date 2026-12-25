import { VARIANT_TIMEOUT_MS } from "./consts";
import { createEnv, timeBench } from "./device";
import { attentionVariants } from "./experiments/attention";
import { chainVariants } from "./experiments/chain";
import { convVariants } from "./experiments/conv";
import { epilogueVariants } from "./experiments/epilogue";
import { fixedCostVariants } from "./experiments/fixedCosts";
import { layerNormVariants } from "./experiments/layerNorm";
import { linearVariants } from "./experiments/linear";
import type { Plan } from "./experiments/shared";
import { shapesFor } from "./numeric";
import type {
  Env,
  LabOptions,
  LabReport,
  LabResult,
  VariantDef,
} from "./types";

export * from "./consts";
export type { LabOptions, LabParams, LabReport, LabResult } from "./types";

const ERROR_SCOPES: GPUErrorFilter[] = [
  "validation",
  "out-of-memory",
  "internal",
];
const BYTES_PER_GIGABYTE = 1e9;

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Kept in first-appearance group order, so each group's data is built once and then dropped. */
const allVariants = (plan: Plan): VariantDef[] => {
  const variants = [
    ...fixedCostVariants(plan),
    ...linearVariants(plan),
    ...layerNormVariants(plan),
    ...epilogueVariants(plan),
    ...attentionVariants(plan),
    ...convVariants(plan),
    ...chainVariants(plan),
  ];
  const groups = [...new Set(variants.map((variant) => variant.group))];
  return groups.flatMap((group) =>
    variants.filter((variant) => variant.group === group),
  );
};

const adapterInfo = (adapter: GPUAdapter): Record<string, string> => {
  const { vendor, architecture, device, description } = adapter.info;
  return { vendor, architecture, device, description };
};

const adapterLimits = (adapter: GPUAdapter): Record<string, number> => {
  const out: Record<string, number> = {};
  // Limits are prototype getters, so `Object.entries` sees none of them.
  for (const key in adapter.limits) {
    const value: unknown = Reflect.get(adapter.limits, key);
    if (typeof value === "number") out[key] = value;
  }
  return out;
};

/** A rejection that arrives after the timeout won the race must not surface as unhandled. */
const withTimeout = <T>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`timed out after ${ms} ms`));
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });

/** Builds, verifies and times one variant inside error scopes; never throws. */
const runVariant = async (
  env: Env,
  variant: VariantDef,
): Promise<LabResult> => {
  const { device } = env;
  const result: LabResult = {
    id: variant.id,
    group: variant.group,
    description: variant.description,
    params: { ...variant.params },
    ok: false,
  };
  for (const filter of ERROR_SCOPES) device.pushErrorScope(filter);
  try {
    const bench = await variant.build(env);
    Object.assign(result.params, bench.params);
    const verdict = await bench.verify();
    result.maxAbsError = verdict.maxAbsError;
    result.ok = verdict.ok;
    if (!verdict.ok) result.error = "output does not match the CPU reference";
    const timing = await timeBench(env, bench);
    result.wallMsPerRun = timing.wallMs;
    result.gpuMsPerRun = timing.gpuMs;
    if (bench.macs !== undefined) {
      result.params.macs = bench.macs;
      result.gmacPerSec = bench.macs / timing.wallMs / 1e6;
    }
    if (bench.bytesMoved !== undefined) {
      result.params.gigabytesPerSec =
        (bench.bytesMoved / BYTES_PER_GIGABYTE / timing.wallMs) * 1_000;
    }
  } catch (error) {
    result.ok = false;
    result.error = describe(error);
  }
  // Popped in reverse and always, or the scopes would leak into the next variant.
  const scoped = await Promise.all(
    ERROR_SCOPES.map(() => device.popErrorScope().catch(() => null)),
  );
  const raised = scoped.find((error) => error !== null);
  if (raised) {
    result.ok = false;
    result.error = [result.error, `GPU error: ${raised.message}`]
      .filter(Boolean)
      .join("; ");
  }
  return result;
};

/**
 * Runs every micro-benchmark on a device of its own and returns plain JSON.
 * Safe on the main thread or in a worker. A variant that fails to compile,
 * produces wrong numbers, hangs or loses the device is recorded with `ok:
 * false` and the run carries on, on a fresh device where needed.
 */
export const runGpuLab = async (
  options: LabOptions = {},
): Promise<LabReport> => {
  const started = performance.now();
  const quick = options.quick ?? false;
  const report = (message: string): void => options.onProgress?.(message);
  const gpu: GPU | undefined = (globalThis.navigator as Navigator | undefined)
    ?.gpu;
  const adapter = await gpu?.requestAdapter({
    powerPreference: "high-performance",
  });
  if (!adapter) throw new Error("WebGPU adapter unavailable");

  const shapes = shapesFor(options.scale);
  const plan: Plan = { shapes, shaderF16: adapter.features.has("shader-f16") };
  const variants = allVariants(plan).filter(
    (variant) =>
      (!quick || variant.quick) &&
      (options.only === undefined ||
        variant.id.includes(options.only) ||
        variant.group.includes(options.only)),
  );

  let env = await createEnv(adapter, { quick, shapes });
  const timestampQuery = env.querySet !== null;
  const results: LabResult[] = [];
  let group = "";
  for (const [index, variant] of variants.entries()) {
    if (variant.group !== group) {
      // Groups never share data, so dropping it here bounds memory to one group.
      env.pool.destroy();
      group = variant.group;
    }
    report(`[${index + 1}/${variants.length}] ${variant.id}`);
    let result: LabResult;
    let hung = false;
    try {
      result = await withTimeout(runVariant(env, variant), VARIANT_TIMEOUT_MS);
    } catch (error) {
      hung = true;
      result = {
        id: variant.id,
        group: variant.group,
        description: variant.description,
        params: { ...variant.params },
        ok: false,
        error: describe(error),
      };
    }
    if (hung || env.lost) {
      const reason = env.lost?.reason ?? "variant hung";
      result.ok = false;
      result.error = [result.error, `device replaced (${reason})`]
        .filter(Boolean)
        .join("; ");
      result.params.deviceReplaced = true;
      env.device.destroy();
      try {
        env = await createEnv(adapter, { quick, shapes });
      } catch (error) {
        // An adapter that has lost its device can refuse another; ask for a new one.
        const fresh = await gpu?.requestAdapter({
          powerPreference: "high-performance",
        });
        if (!fresh) {
          results.push(result);
          report(`stopping: no adapter after device loss (${describe(error)})`);
          break;
        }
        env = await createEnv(fresh, { quick, shapes });
      }
    }
    results.push(result);
  }
  env.pool.destroy();
  env.device.destroy();

  return {
    adapter: adapterInfo(adapter),
    features: [...adapter.features].sort(),
    limits: adapterLimits(adapter),
    timestampQuery,
    shaderF16: plan.shaderF16,
    quick,
    totalMs: performance.now() - started,
    results,
  };
};
