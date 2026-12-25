import { CONFIDENCE_THRESHOLD } from "@/lib/detection";
import type { MatchSummary } from "../compare";
import { SCORE_TOLERANCE } from "../compare";
import type { CandidateResult, PacedStats, PhaseStats } from "../harness";
import { orderedNeeds } from "../needs";
import type { BenchParams } from "../params";
import { TARGET_ROUND_TRIP_MS } from "../results";
import type { BenchResults } from "../results";
import type { Summary } from "../stats";
import type { GpuProbe } from "../worker/types";
import { el, facts, table } from "./dom";

export * from "./dom";

const MISSING = "n/a";

/** Rows of each profile table shown on the page; the copied JSON has the rest. */
const PROFILE_ROWS_SHOWN = 12;

const wholeNumber = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});
const oneDecimal = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const percentFormat = new Intl.NumberFormat("en-US", {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

// Saved results come back from JSON, where a number that was not finite is text.
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const ms = (value: unknown): string =>
  finite(value) ? `${wholeNumber.format(value)} ms` : MISSING;

const percent = (value: unknown): string =>
  finite(value) ? percentFormat.format(value) : MISSING;

const fixed = (value: unknown, digits: number): string =>
  finite(value) ? value.toFixed(digits) : MISSING;

const spread = (summary: Summary | undefined): string =>
  summary
    ? `${ms(summary.median)} (${wholeNumber.format(summary.p10)} to ${wholeNumber.format(summary.p90)}, n ${summary.n})`
    : MISSING;

const when = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dateTime.format(date);
};

export const renderNeeds = (): HTMLElement =>
  el(
    "section",
    "",
    el("h2", "", "What I need from you"),
    el(
      "ul",
      "needs",
      ...orderedNeeds().map((need) =>
        el(
          "li",
          `need ${need.status}`,
          el(
            "span",
            `need-status ${need.status === "done" ? "good" : ""}`,
            need.status === "done" ? "DONE" : "OPEN",
          ),
          el(
            "div",
            "",
            el(
              "div",
              "need-title",
              need.title,
              need.onlyIf !== undefined && el("span", "tag", need.onlyIf),
            ),
            el("div", "small", need.detail),
          ),
        ),
      ),
    ),
    el(
      "p",
      "small",
      `Last updated: build ${__COMMIT_SHA__}, ${when(__BENCH_BUILD_TIME__)}`,
    ),
  );

export const renderDevice = (
  probe: GpuProbe | undefined,
  params: BenchParams,
): HTMLElement => {
  const isolated = probe?.crossOriginIsolated ?? crossOriginIsolated;
  const yesNo = (value: boolean, yes: string, no: string) =>
    el("span", value ? "good" : "bad", value ? yes : no);
  return el(
    "section",
    "",
    el("h2", "", "This device"),
    probe?.reason !== undefined && el("p", "bad", probe.reason),
    probe?.f16Waived === true &&
      el(
        "p",
        "bad",
        "Running without shader-f16 because the address asked to. For testing this page only.",
      ),
    ...params.problems.map((problem) => el("p", "bad", problem)),
    facts([
      [
        "Isolated",
        yesNo(
          isolated,
          "Yes, cross-origin isolated",
          "No. The runtime is limited to one thread, so timings here are not the app's.",
        ),
      ],
      [
        "WebGPU",
        probe
          ? yesNo(probe.supported, "Ready", "Not usable")
          : "Checking this device",
      ],
      ["shader-f16", probe && yesNo(probe.shaderF16, "Present", "Missing")],
      [
        "GPU",
        probe?.adapter &&
          [
            probe.adapter.vendor,
            probe.adapter.architecture,
            probe.adapter.device,
            probe.adapter.description,
          ]
            .filter((part) => part.length > 0)
            .join(", "),
      ],
      [
        "Runtime",
        probe &&
          `onnxruntime-web ${probe.ortVersion}, ${probe.wasmThreads} threads`,
      ],
      ["Model", params.modelUrl],
    ]),
  );
};

const figure = (
  title: string,
  beforeMs: number,
  afterMs: number,
  footnote: string,
): HTMLElement => {
  const line = (key: string, value: number, className: string) =>
    el(
      "div",
      "figure-line",
      el("span", "figure-key", key),
      el(
        "span",
        `figure-value ${className}`,
        finite(value) ? wholeNumber.format(value) : MISSING,
        el("span", "figure-unit", "MS"),
      ),
    );
  return el(
    "div",
    "figure",
    el("div", "label", title),
    line("BEFORE", beforeMs, ""),
    line("AFTER", afterMs, afterMs <= TARGET_ROUND_TRIP_MS ? "good" : ""),
    el("div", "small", footnote),
  );
};

const matchNote = (match: MatchSummary): string => {
  if (match.verdict === "MISMATCH") {
    return `Frames that differ: ${match.failedFrames} of ${match.frames}. ${match.worst?.reasons[0] ?? ""}`;
  }
  if (match.detectionsCompared === 0) {
    return `No frame held a detection above ${CONFIDENCE_THRESHOLD}, so this says little. Top scores agree within ${fixed(match.maxTopScoreDiff, 4)}. Add drive frames for a real check.`;
  }
  return `${match.detectionsCompared} detections compared across ${match.frames} frames, scores within ${fixed(match.maxScoreDiff, 4)}, boxes within ${fixed(match.maxCornerPx, 2)} px.`;
};

export const renderHeadline = (results: BenchResults): HTMLElement => {
  const { headline } = results;
  if (!headline) {
    return el(
      "section",
      "",
      el("h2", "", "Result"),
      el(
        "p",
        "small",
        results.candidates.length > 0
          ? "No candidate finished with a comparison yet."
          : "Nothing measured yet. Tap Run benchmark.",
      ),
    );
  }
  const chosen = results.candidates.find(
    (candidate) => candidate.id === headline.candidate,
  );
  const { unpaced, paced } = headline;
  return el(
    "section",
    "",
    el("h2", "", "Result"),
    el(
      "p",
      "small",
      headline.matched
        ? `Fastest candidate whose detections match: ${headline.candidate}. Round trip is capture to result, median of the run.`
        : `No candidate matched. Showing the fastest, ${headline.candidate}, which does not.`,
    ),
    el(
      "div",
      "headline",
      unpaced &&
        figure(
          "Back to back",
          unpaced.beforeMs,
          unpaced.afterMs,
          "Scans one after another, no rest between them.",
        ),
      paced &&
        figure(
          "At the app's pace",
          paced.beforeMs,
          paced.afterMs,
          `Before: ${oneDecimal.format(paced.beforeScansPerMinute)} scans a minute, GPU busy ${percent(paced.beforeBusyShare)}. After: ${oneDecimal.format(paced.afterScansPerMinute)} a minute, busy ${percent(paced.afterBusyShare)}.`,
        ),
    ),
    el(
      "div",
      `verdict ${headline.verdict === "MATCH" ? "good" : "bad"}`,
      headline.verdict,
    ),
    chosen?.match && el("p", "small", matchNote(chosen.match)),
    el(
      "p",
      "small",
      `Target: ${TARGET_ROUND_TRIP_MS} ms or less on the Pixel Fold. Measured ${when(results.measuredAt)}.`,
    ),
  );
};

const beforeAfter = (
  pair: { baseline: PhaseStats; candidate: PhaseStats } | undefined,
): string =>
  pair
    ? `${ms(pair.baseline.roundTrip.median)} to ${ms(pair.candidate.roundTrip.median)}`
    : MISSING;

const pacedCell = (
  pair: { baseline: PacedStats; candidate: PacedStats } | undefined,
  pick: (stats: PacedStats) => string,
): string =>
  pair ? `${pick(pair.baseline)} to ${pick(pair.candidate)}` : MISSING;

const captureCell = (candidate: CandidateResult): string => {
  const { info } = candidate;
  if (!info) {
    return MISSING;
  }
  if (info.captureError !== undefined) {
    return "fell back";
  }
  if (info.captureEngaged === undefined) {
    return MISSING;
  }
  return info.captureEngaged ? "replaying" : "not replaying";
};

export const renderCandidates = (results: BenchResults): HTMLElement =>
  el(
    "section",
    "",
    el("h2", "", "Every candidate"),
    results.candidates.length === 0
      ? el("p", "small", "Nothing measured yet.")
      : table(
          [
            "Candidate",
            "Back to back",
            "Paced",
            "Scans a minute",
            "GPU busy",
            "Output",
            "Capture",
            "Load",
          ],
          results.candidates.map((candidate) => [
            el(
              "div",
              "",
              el("div", "choice-name", candidate.id),
              el("div", "small", candidate.error ?? candidate.description),
            ),
            beforeAfter(candidate.unpaced),
            beforeAfter(candidate.paced),
            pacedCell(candidate.paced, (stats) =>
              oneDecimal.format(stats.scansPerMinute),
            ),
            pacedCell(candidate.paced, (stats) => percent(stats.busyShare)),
            candidate.match
              ? el(
                  "div",
                  "",
                  el(
                    "div",
                    candidate.match.verdict === "MATCH" ? "good" : "bad",
                    candidate.match.verdict,
                  ),
                  el(
                    "div",
                    "small",
                    `${candidate.match.detectionsCompared} dets, top scores within ${fixed(candidate.match.maxTopScoreDiff, 4)}`,
                  ),
                )
              : MISSING,
            captureCell(candidate),
            ms(candidate.info?.loadMs),
          ]),
          0,
        ),
    results.candidates.length > 0 &&
      el(
        "p",
        "small",
        `Each "before" is the app's current path, measured in turns with that candidate so heat affects both alike. Output is MATCH when every detection above ${CONFIDENCE_THRESHOLD} has a partner within ${SCORE_TOLERANCE} of its score and 1 px of its box.`,
      ),
    results.baseline &&
      el(
        "p",
        "small",
        `Baseline detail: back to back ${spread(results.candidates.find((candidate) => candidate.unpaced)?.unpaced?.baseline.roundTrip)}, of which the model ${spread(results.candidates.find((candidate) => candidate.unpaced)?.unpaced?.baseline.inference)}.`,
      ),
  );

export const renderProfile = (
  results: BenchResults,
): HTMLElement | undefined => {
  const { profile } = results;
  if (!profile) {
    return undefined;
  }
  if (!profile.nodes.gpuTimed) {
    return el(
      "section",
      "",
      el("h2", "", "Per-node profile"),
      el(
        "p",
        "small",
        "This device did not time its GPU work, so there is nothing per node to show.",
      ),
    );
  }
  return el(
    "section",
    "",
    el("h2", "", "Per-node profile"),
    el(
      "p",
      "small",
      `${ms(profile.nodes.totalMs)} of GPU time a scan across ${wholeNumber.format(profile.nodes.dispatches)} dispatches, averaged over ${profile.nodes.scans} scans. Slowest first; the copied results hold the top ${profile.nodes.nodes.length}.`,
    ),
    table(
      ["Operation", "ms", "Runs"],
      profile.operations.operations
        .slice(0, PROFILE_ROWS_SHOWN)
        .map((operation) => [
          operation.site === "cpu" ? `${operation.op} (cpu)` : operation.op,
          fixed(operation.ms, 1),
          fixed(operation.count, 0),
        ]),
    ),
    table(
      ["Node", "Op", "ms", "Shapes"],
      profile.nodes.nodes
        .slice(0, PROFILE_ROWS_SHOWN)
        .map((node) => [
          node.node,
          node.op,
          fixed(node.ms, 2),
          node.shapes ?? "",
        ]),
    ),
  );
};

export const renderErrors = (results: BenchResults): HTMLElement | undefined =>
  results.errors.length === 0 && results.aborted === undefined
    ? undefined
    : el(
        "section",
        "",
        el("h2", "", "Problems"),
        results.aborted !== undefined &&
          el("p", "bad", `Stopped early: ${results.aborted}`),
        ...results.errors.map((error) =>
          el("p", "bad", `${error.where}: ${error.message}`),
        ),
      );
