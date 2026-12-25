import { isArray, isNumber, isPlainObject, isString } from "remeda";

/** One time the drive passed a patrol vehicle. */
export type PassLabel = {
  /** When the camera car drew level with it. */
  passedAtSec: number;
  /** When a person watching the clip can first make it out. */
  visibleFromSec?: number;
};

export type ClipLabels = {
  file: string;
  /** Empty or absent for a clip with no patrol vehicle in it. */
  passes?: PassLabel[];
};

export type DriveLabels = { clips: ClipLabels[] };

const isPassLabel = (value: unknown): value is PassLabel =>
  isPlainObject(value) &&
  isNumber(value.passedAtSec) &&
  (value.visibleFromSec === undefined || isNumber(value.visibleFromSec));

const isClipLabels = (value: unknown): value is ClipLabels =>
  isPlainObject(value) &&
  isString(value.file) &&
  (value.passes === undefined ||
    (isArray(value.passes) && value.passes.every(isPassLabel)));

export const isDriveLabels = (value: unknown): value is DriveLabels =>
  isPlainObject(value) &&
  isArray(value.clips) &&
  value.clips.every(isClipLabels);

export type PassScore = {
  passedAtSec: number;
  windowStartSec: number;
  /**
   * Seconds between the meter first showing a contact inside the window and
   * the pass. Undefined when it never did: a miss.
   */
  warningSec: number | undefined;
  /** The same, measured from the first full alert. */
  alertWarningSec: number | undefined;
};

export type ClipScore = {
  file: string;
  durationSec: number;
  passes: PassScore[];
  /** Contact episodes that touch no pass window. */
  falseEpisodes: number;
  modelRuns: number;
  skips: number;
  busyMs: number;
};

export type ArmSummary = {
  clips: number;
  hours: number;
  passes: number;
  missed: number;
  /** Median over every pass, a miss counting as zero seconds. */
  medianWarningSec: number | undefined;
  /** Median over the passes that were caught. */
  medianCaughtWarningSec: number | undefined;
  falseEpisodes: number;
  falseEpisodesPerHour: number;
  modelRuns: number;
  skips: number;
  /** Share of the footage spent on scans that ran the model. */
  busyShare: number;
};
