import { isPlainObject } from "remeda";
import { DEFAULT_MODEL, modelWeightsUrl } from "@/lib/detectionModels";
import { DEFAULT_PROFILE_SCANS, PROTOCOLS, PROTOCOL_PARAMS } from "./consts";
import type { BenchMode, BenchParams, Protocol } from "./types";

export * from "./consts";
export * from "./types";

const FLAG_ON = "1";

const MS_PER_SECOND = 1_000;

const positiveNumber = (
  query: URLSearchParams,
  name: string,
): number | undefined => {
  const value = Number(query.get(name));
  return query.has(name) && Number.isFinite(value) && value > 0
    ? value
    : undefined;
};

const parseJsonObject = (
  query: URLSearchParams,
  name: string,
  problems: string[],
): Record<string, unknown> | undefined => {
  const raw = query.get(name);
  if (raw === null) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (isPlainObject(value)) {
      return value;
    }
    problems.push(`?${name}= must be a JSON object`);
  } catch {
    problems.push(`?${name}= is not valid JSON`);
  }
  return undefined;
};

/** Read the page's settings out of a query string. */
export const parseParams = (search: string, pageUrl: string): BenchParams => {
  const query = new URLSearchParams(search);
  const problems: string[] = [];
  const overrides: Partial<Protocol> = {};
  for (const key of Object.keys(PROTOCOL_PARAMS) as (keyof Protocol)[]) {
    const raw = query.get(PROTOCOL_PARAMS[key]);
    if (raw === null) {
      continue;
    }
    const value = Number(raw);
    if (Number.isFinite(value) && value >= 0) {
      overrides[key] = value;
    } else {
      problems.push(`?${PROTOCOL_PARAMS[key]}= must be a number`);
    }
  }
  const model = query.get("model");
  const mode: BenchMode = query.get("mode") === "full" ? "full" : "quick";
  const only = query.get("only");
  return {
    // Relative addresses resolve against the page, for a file served beside it.
    modelUrl: model
      ? new URL(model, pageUrl).href
      : modelWeightsUrl(DEFAULT_MODEL),
    modelOverridden: model !== null,
    waiveShaderF16: query.get("nof16") === FLAG_ON,
    mode,
    overrides,
    custom: parseJsonObject(query, "custom", problems),
    engineOptions: parseJsonObject(query, "engine", problems),
    perturb: query.get("perturb") === FLAG_ON,
    only: only ? only.split(",").filter((id) => id.length > 0) : undefined,
    profileRunner: query.get("profileRunner") ?? "baseline",
    profileScans:
      positiveNumber(query, "profileScans") ?? DEFAULT_PROFILE_SCANS,
    // Given in seconds; a software GPU needs minutes for what a phone does in
    // under one.
    scanTimeoutMs: ((seconds) =>
      seconds === undefined ? undefined : seconds * MS_PER_SECOND)(
      positiveNumber(query, "timeout"),
    ),
    problems,
  };
};

export const protocolFor = (
  mode: BenchMode,
  overrides: Partial<Protocol>,
): Protocol => ({ ...PROTOCOLS[mode], ...overrides });
