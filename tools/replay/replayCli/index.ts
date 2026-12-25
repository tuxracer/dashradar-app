import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CONFIDENCE_THRESHOLD } from "@/lib/detection";
import type { Size } from "@/lib/detection";
import {
  FAR_VIEW_CENTER,
  fixedView,
  MIN_TILE_ZOOM,
  nativeTileZoom,
} from "@/lib/scanPlanner";
import { ZOOM_OFF } from "@/workers/detection/consts";
import {
  createClipFrameSource,
  probeClip,
  streamRegionInClip,
} from "../clipFrames";
import { emptyModel, loadOnnxModel } from "../modelRunner";
import { isDriveLabels, scoreClip, summarizeArm } from "../scoreDrive";
import type { ArmSummary, ClipLabels, DriveLabels } from "../scoreDrive";
import {
  ARMS,
  DEFAULT_ROUND_TRIP_MS,
  DEFAULT_SKIP_ROUND_TRIP_MS,
  isArmName,
  simulateDrive,
} from "../simulateDrive";
import type { ArmName, InferFrame, ReplayArm } from "../simulateDrive";
import { DEFAULT_REPORT_PATH, END_MARGIN_SEC, USAGE } from "./consts";
import { ReplayUsageError, isReplayUsageError } from "./types";
import type { ArmReport, ReplayOptions, ReplayReport } from "./types";

export * from "./consts";
export * from "./types";

const FAKE_MODELS: Readonly<Record<string, InferFrame>> = {
  empty: emptyModel,
};

const numberOption = (
  name: string,
  value: string | undefined,
  fallback: number,
): number => {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new ReplayUsageError(`--${name} must be a number, got "${value}".`);
  }
  return parsed;
};

const required = (name: string, value: string | undefined): string => {
  if (value === undefined) {
    throw new ReplayUsageError(`--${name} is required.`);
  }
  return value;
};

export const parseReplayArgs = (argv: string[]): ReplayOptions => {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        weights: { type: "string" },
        labels: { type: "string" },
        "clips-dir": { type: "string" },
        arm: { type: "string", default: "both" },
        "round-trip-ms": { type: "string" },
        "skip-round-trip-ms": { type: "string" },
        threshold: { type: "string" },
        out: { type: "string", default: DEFAULT_REPORT_PATH },
        // Unlisted in the usage text: swaps the model for a stand-in.
        "fake-model": { type: "string" },
      },
    }));
  } catch (error) {
    throw new ReplayUsageError(
      error instanceof Error ? error.message : String(error),
    );
  }
  const fakeModel = values["fake-model"] ?? process.env.REPLAY_FAKE_MODEL;
  if (fakeModel !== undefined && !(fakeModel in FAKE_MODELS)) {
    throw new ReplayUsageError(`Unknown fake model "${fakeModel}".`);
  }
  if (values.arm !== "both" && !isArmName(values.arm)) {
    throw new ReplayUsageError(
      `--arm must be baseline, range, or both, got "${values.arm}".`,
    );
  }
  return {
    weights:
      fakeModel === undefined
        ? required("weights", values.weights)
        : values.weights,
    labels: required("labels", values.labels),
    clipsDir: required("clips-dir", values["clips-dir"]),
    arms: values.arm === "both" ? ["baseline", "range"] : [values.arm],
    device: {
      roundTripMs: numberOption(
        "round-trip-ms",
        values["round-trip-ms"],
        DEFAULT_ROUND_TRIP_MS,
      ),
      skipRoundTripMs: numberOption(
        "skip-round-trip-ms",
        values["skip-round-trip-ms"],
        DEFAULT_SKIP_ROUND_TRIP_MS,
      ),
    },
    threshold: numberOption(
      "threshold",
      values.threshold,
      CONFIDENCE_THRESHOLD,
    ),
    out: values.out,
    fakeModel,
  };
};

const readLabels = async (path: string): Promise<DriveLabels> => {
  const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isDriveLabels(parsed)) {
    throw new ReplayUsageError(
      `${path} is not a labels file: expected { "clips": [{ "file", "passes": [{ "passedAtSec", "visibleFromSec"? }] }] }.`,
    );
  }
  return parsed;
};

/**
 * Throws unless every view this arm can ask for reads enough clip pixels, so a
 * clip that is too small fails before any inference is spent on it.
 */
const assertClipFitsArm = (clip: Size, arm: ReplayArm): void => {
  streamRegionInClip(clip, arm.stream, fixedView(ZOOM_OFF));
  const zoom = nativeTileZoom(arm.stream);
  if (arm.longRange && zoom >= MIN_TILE_ZOOM) {
    streamRegionInClip(clip, arm.stream, {
      kind: "far",
      zoom,
      center: FAR_VIEW_CENTER,
    });
  }
};

const seconds = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const percent = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 1,
});

const warningText = (warningSec: number | undefined): string =>
  warningSec === undefined ? "missed" : `${seconds.format(warningSec)} s`;

const table = (rows: string[][]): string => {
  const widths = rows[0].map((_, column) =>
    Math.max(...rows.map((row) => row[column].length)),
  );
  return rows
    .map((row) =>
      row.map((cell, column) => cell.padEnd(widths[column])).join("  "),
    )
    .join("\n");
};

const summaryRow = (name: ArmName, summary: ArmSummary): string[] => [
  name,
  String(summary.passes),
  String(summary.missed),
  summary.medianWarningSec === undefined
    ? "n/a"
    : `${seconds.format(summary.medianWarningSec)} s`,
  seconds.format(summary.falseEpisodesPerHour),
  String(summary.modelRuns),
  String(summary.skips),
  percent.format(summary.busyShare),
];

/** The report as the two tables printed to the terminal. */
export const formatReport = (report: ReplayReport): string => {
  const names = Object.keys(report.arms).filter(isArmName);
  const summary = table([
    [
      "arm",
      "passes",
      "missed",
      "median warning",
      "false/hour",
      "model runs",
      "skips",
      "busy",
    ],
    ...names.flatMap((name) => {
      const arm = report.arms[name];
      return arm ? [summaryRow(name, arm.summary)] : [];
    }),
  ]);
  const first = report.arms[names[0]];
  const passRows = (first?.clips ?? []).flatMap((clip, clipIndex) =>
    clip.passes.map((pass, passIndex) => [
      clip.file,
      `${seconds.format(pass.passedAtSec)} s`,
      ...names.map((name) =>
        warningText(
          report.arms[name]?.clips[clipIndex].passes[passIndex].warningSec,
        ),
      ),
    ]),
  );
  if (passRows.length === 0) {
    return summary;
  }
  return `${summary}\n\n${table([["clip", "passed at", ...names], ...passRows])}`;
};

const replayClip = async (
  clip: ClipLabels,
  path: string,
  size: Size,
  durationSec: number,
  arm: ReplayArm,
  options: ReplayOptions,
  infer: InferFrame,
): Promise<ArmReport["clips"][number]> => {
  const simulation = await simulateDrive({
    durationSec,
    arm,
    device: options.device,
    threshold: options.threshold,
    scan: createClipFrameSource(path, size, arm.stream),
    infer,
  });
  return { ...scoreClip(clip, simulation), timeline: simulation.timeline };
};

/** Replay every labelled clip through each arm and assemble the report. */
export const runReplay = async (
  options: ReplayOptions,
  log: (line: string) => void = () => {},
): Promise<ReplayReport> => {
  const labels = await readLabels(options.labels);
  const arms = options.arms.map((name) => ARMS[name]);
  const clips = await Promise.all(
    labels.clips.map(async (clip) => {
      const path = join(options.clipsDir, clip.file);
      return { clip, path, info: await probeClip(path) };
    }),
  );
  for (const { info } of clips) {
    arms.forEach((arm) => assertClipFitsArm(info, arm));
  }
  const infer =
    options.fakeModel !== undefined
      ? FAKE_MODELS[options.fakeModel]
      : await loadOnnxModel(required("weights", options.weights));

  const report: ReplayReport = {
    generatedAt: new Date().toISOString(),
    headlineEvent: "contact",
    settings: {
      weights: options.weights,
      fakeModel: options.fakeModel,
      threshold: options.threshold,
      device: options.device,
    },
    arms: {},
  };
  for (const arm of arms) {
    const scored: ArmReport["clips"] = [];
    for (const { clip, path, info } of clips) {
      log(`${arm.name}: ${clip.file}`);
      scored.push(
        await replayClip(
          clip,
          path,
          info,
          Math.max(0, info.durationSec - END_MARGIN_SEC),
          arm,
          options,
          infer,
        ),
      );
    }
    report.arms[arm.name] = { summary: summarizeArm(scored), clips: scored };
  }
  return report;
};

/** The command-line entry: returns the process exit code. */
export const runReplayCli = async (argv: string[]): Promise<number> => {
  try {
    const options = parseReplayArgs(argv);
    const report = await runReplay(options, (line) => console.error(line));
    await writeFile(options.out, `${JSON.stringify(report, null, 2)}\n`);
    console.log(formatReport(report));
    console.log(`\nWrote ${options.out}`);
    return 0;
  } catch (error) {
    if (isReplayUsageError(error)) {
      console.error(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    throw error;
  }
};
