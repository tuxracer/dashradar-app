import { isBoolean, isPlainObject } from "remeda";
import type { BenchParams } from "../params";
import type { RunnerSpec } from "../worker/types";
import {
  BASELINE_SPEC,
  CUSTOM_ID,
  ENGINE_ID,
  ENGINE_VARIANT_SPECS,
  PERTURBED_ID,
  QUICK_UNTICKED,
  STANDARD_SPECS,
} from "./consts";

export * from "./consts";

/**
 * The ort-custom candidate from `?custom=`. The JSON may hold `sessionOptions`
 * (onnxruntime-web session options), `configEntries` (flat session config
 * keys such as "session.disable_prepacking", merged into the options' `extra`),
 * `capture` and `providerObjectForm`.
 */
const customSpec = (custom: Record<string, unknown>): RunnerSpec => {
  const sessionOptions = isPlainObject(custom.sessionOptions)
    ? custom.sessionOptions
    : {};
  const extra = isPlainObject(sessionOptions.extra) ? sessionOptions.extra : {};
  const configEntries = isPlainObject(custom.configEntries)
    ? custom.configEntries
    : {};
  return {
    id: CUSTOM_ID,
    description: "Settings from this page's address",
    kind: "ort",
    capture: isBoolean(custom.capture) ? custom.capture : undefined,
    providerObjectForm: custom.providerObjectForm === true,
    sessionOptions: {
      ...sessionOptions,
      extra: { ...extra, ...configEntries },
    },
  };
};

/** Every candidate this page can run, given its build and its address. */
export const candidateSpecs = (params: BenchParams): RunnerSpec[] => [
  {
    id: ENGINE_ID,
    description: params.engineOptions
      ? "The purpose-built engine, with settings from this page's address"
      : "The purpose-built WebGPU engine, same weights, fused kernels",
    kind: "engine",
    engineOptions: params.engineOptions,
  },
  ...ENGINE_VARIANT_SPECS,
  ...(params.custom ? [customSpec(params.custom)] : []),
  ...STANDARD_SPECS,
  ...(params.perturb
    ? [
        {
          ...BASELINE_SPEC,
          id: PERTURBED_ID,
          description: "Test only: outputs corrupted on purpose",
          perturb: true,
        },
      ]
    : []),
];

/** Whether a candidate starts ticked. */
export const tickedByDefault = (id: string, params: BenchParams): boolean => {
  if (params.only) {
    return params.only.includes(id);
  }
  return params.mode === "full" || !QUICK_UNTICKED.includes(id);
};
