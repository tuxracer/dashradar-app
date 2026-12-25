import { isArray, isPlainObject } from "remeda";
import { CONTROL_ID, PERTURBED_ID } from "../candidates";
import type { CandidateResult } from "../harness";
import {
  MAX_REASONS,
  RESULTS_MAX_CHARS,
  RESULTS_SCHEMA,
  RESULTS_STORAGE_KEY,
  RESULT_DECIMALS,
  TRIMMED_LAB_CHARS,
  TRIMMED_PROFILE_ROWS,
} from "./consts";
import type { BenchResults, Headline } from "./types";

export * from "./consts";
export * from "./types";

/** Candidates that exist to check the method, never to be shipped. */
const NOT_A_CONTENDER: readonly string[] = [CONTROL_ID, PERTURBED_ID];

const speed = (candidate: CandidateResult): number =>
  candidate.paced?.candidate.roundTrip.median ??
  candidate.unpaced?.candidate.roundTrip.median ??
  Number.POSITIVE_INFINITY;

/**
 * The figures for the top of the page: the fastest candidate whose outputs
 * match, or, when none match, the fastest one with its mismatch stated. Each
 * "before" is the baseline as measured interleaved with that same candidate.
 */
export const pickHeadline = (
  candidates: readonly CandidateResult[],
): Headline | undefined => {
  const measured = candidates.filter(
    (candidate) =>
      !NOT_A_CONTENDER.includes(candidate.id) &&
      candidate.match !== undefined &&
      Number.isFinite(speed(candidate)),
  );
  const fastest = (pool: readonly CandidateResult[]) =>
    pool.reduce<CandidateResult | undefined>(
      (best, candidate) =>
        best === undefined || speed(candidate) < speed(best) ? candidate : best,
      undefined,
    );
  const matching = fastest(
    measured.filter((candidate) => candidate.match?.verdict === "MATCH"),
  );
  const chosen = matching ?? fastest(measured);
  if (!chosen?.match) {
    return undefined;
  }
  const { unpaced, paced } = chosen;
  return {
    candidate: chosen.id,
    verdict: chosen.match.verdict,
    matched: matching !== undefined,
    unpaced: unpaced && {
      beforeMs: unpaced.baseline.roundTrip.median,
      afterMs: unpaced.candidate.roundTrip.median,
    },
    paced: paced && {
      beforeMs: paced.baseline.roundTrip.median,
      afterMs: paced.candidate.roundTrip.median,
      beforeScansPerMinute: paced.baseline.scansPerMinute,
      afterScansPerMinute: paced.candidate.scansPerMinute,
      beforeBusyShare: paced.baseline.busyShare,
      afterBusyShare: paced.candidate.busyShare,
    },
  };
};

export const emptyResults = (): BenchResults => ({
  schema: RESULTS_SCHEMA,
  build: {
    commit: __COMMIT_SHA__,
    builtAt: __BENCH_BUILD_TIME__,
    ortVersion: __ORT_VERSION__,
  },
  measuredAt: new Date().toISOString(),
  page: `${location.origin}${location.pathname}`,
  userAgent: navigator.userAgent,
  screen: {
    width: screen.width,
    height: screen.height,
    pixelRatio: devicePixelRatio,
  },
  candidates: [],
  errors: [],
});

const stringify = (results: BenchResults): string => {
  const scale = 10 ** RESULT_DECIMALS;
  return JSON.stringify(results, (key, value: unknown) => {
    if (typeof value === "number") {
      // Infinity and NaN are not JSON; null would hide which it was.
      return Number.isFinite(value)
        ? Math.round(value * scale) / scale
        : String(value);
    }
    if (key === "reasons" && isArray(value)) {
      return value.slice(0, MAX_REASONS);
    }
    return value;
  });
};

/**
 * The results as one compact JSON string, kept under RESULTS_MAX_CHARS by
 * cutting the bulkiest diagnostic parts first: the tail of the per-node
 * profile, then the lab report. The measurements themselves are never cut.
 */
export const serializeResults = (results: BenchResults): string => {
  const full = stringify(results);
  if (full.length <= RESULTS_MAX_CHARS) {
    return full;
  }
  const trimmedProfile: BenchResults = {
    ...results,
    profile: results.profile && {
      ...results.profile,
      nodes: {
        ...results.profile.nodes,
        nodes: results.profile.nodes.nodes.slice(0, TRIMMED_PROFILE_ROWS),
      },
    },
  };
  const smaller = stringify(trimmedProfile);
  if (smaller.length <= RESULTS_MAX_CHARS || results.lab === undefined) {
    return smaller;
  }
  return stringify({
    ...trimmedProfile,
    lab: {
      truncated: true,
      head: JSON.stringify(results.lab).slice(0, TRIMMED_LAB_CHARS),
    },
  });
};

export const saveResults = (results: BenchResults) => {
  try {
    localStorage.setItem(RESULTS_STORAGE_KEY, serializeResults(results));
  } catch {
    // Private browsing or a full quota: the results stay on screen regardless.
  }
};

/**
 * The last saved results. Trusted as far as being an object with the two lists
 * the page iterates; it is this page's own output, and a build that changed
 * the schema starts fresh instead of reading the old one.
 */
export const loadSavedResults = (): BenchResults | undefined => {
  try {
    const raw = localStorage.getItem(RESULTS_STORAGE_KEY);
    const value: unknown = raw === null ? undefined : JSON.parse(raw);
    if (
      isPlainObject(value) &&
      value.schema === RESULTS_SCHEMA &&
      isArray(value.candidates) &&
      isArray(value.errors)
    ) {
      return value as BenchResults;
    }
  } catch {
    // Unreadable storage is the same as none.
  }
  return undefined;
};
