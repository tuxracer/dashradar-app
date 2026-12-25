import { ALERT_THRESHOLD, CONTACT_THRESHOLD } from "@/lib/radarSignal";
import { MS_PER_SEC } from "../simulateDrive";
import type { DriveSimulation, TimelineEntry } from "../simulateDrive";
import {
  DEFAULT_VISIBLE_BEFORE_SEC,
  EPISODE_MERGE_SEC,
  SEC_PER_HOUR,
} from "./consts";
import type {
  ArmSummary,
  ClipLabels,
  ClipScore,
  PassLabel,
  PassScore,
} from "./types";

export * from "./consts";
export * from "./types";

type Window = { startSec: number; endSec: number };

/**
 * The meter registers a contact: the brackets leave idle and the status word
 * leaves SCANNING. Same comparison as `stepMeter`'s `hasSignal`.
 */
const isContact = (entry: TimelineEntry): boolean =>
  entry.signal >= CONTACT_THRESHOLD;

const isAlert = (entry: TimelineEntry): boolean =>
  entry.signal >= ALERT_THRESHOLD;

const passWindow = (pass: PassLabel): Window => ({
  startSec: Math.max(
    0,
    pass.visibleFromSec ?? pass.passedAtSec - DEFAULT_VISIBLE_BEFORE_SEC,
  ),
  endSec: pass.passedAtSec,
});

const inWindow = (atSec: number, window: Window): boolean =>
  atSec >= window.startSec && atSec <= window.endSec;

/** Seconds from the first matching reply inside the window to its end. */
const warningIn = (
  timeline: TimelineEntry[],
  window: Window,
  matches: (entry: TimelineEntry) => boolean,
): number | undefined => {
  const first = timeline.find(
    (entry) => inWindow(entry.atSec, window) && matches(entry),
  );
  return first === undefined ? undefined : window.endSec - first.atSec;
};

/** Contact times grouped into runs with no gap of EPISODE_MERGE_SEC or more. */
const contactEpisodes = (timeline: TimelineEntry[]): number[][] => {
  const episodes: number[][] = [];
  for (const entry of timeline.filter(isContact)) {
    const current = episodes.at(-1);
    const last = current?.at(-1);
    if (
      current !== undefined &&
      last !== undefined &&
      entry.atSec - last < EPISODE_MERGE_SEC
    ) {
      current.push(entry.atSec);
    } else {
      episodes.push([entry.atSec]);
    }
  }
  return episodes;
};

/**
 * Score one replayed clip against its labels. An episode counts as false only
 * when none of it falls inside a pass window, so the tail the tracker coasts
 * after a real pass is not charged as a second, false alarm.
 */
export const scoreClip = (
  labels: ClipLabels,
  simulation: DriveSimulation,
): ClipScore => {
  const labelled = labels.passes ?? [];
  const windows = labelled.map(passWindow);
  const passes = labelled.map<PassScore>((pass, index) => ({
    passedAtSec: pass.passedAtSec,
    windowStartSec: windows[index].startSec,
    warningSec: warningIn(simulation.timeline, windows[index], isContact),
    alertWarningSec: warningIn(simulation.timeline, windows[index], isAlert),
  }));
  const falseEpisodes = contactEpisodes(simulation.timeline).filter(
    (episode) =>
      !episode.some((atSec) =>
        windows.some((window) => inWindow(atSec, window)),
      ),
  ).length;
  return {
    file: labels.file,
    durationSec: simulation.durationSec,
    passes,
    falseEpisodes,
    modelRuns: simulation.modelRuns,
    skips: simulation.skips,
    busyMs: simulation.busyMs,
  };
};

export const median = (values: number[]): number | undefined => {
  if (values.length === 0) {
    return undefined;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

const sum = (values: number[]): number =>
  values.reduce((total, value) => total + value, 0);

/** Fold every clip's score into the numbers one arm is judged by. */
export const summarizeArm = (clips: ClipScore[]): ArmSummary => {
  const passes = clips.flatMap((clip) => clip.passes);
  const caught = passes.flatMap((pass) =>
    pass.warningSec === undefined ? [] : [pass.warningSec],
  );
  const durationSec = sum(clips.map((clip) => clip.durationSec));
  const hours = durationSec / SEC_PER_HOUR;
  const falseEpisodes = sum(clips.map((clip) => clip.falseEpisodes));
  return {
    clips: clips.length,
    hours,
    passes: passes.length,
    missed: passes.length - caught.length,
    medianWarningSec: median(passes.map((pass) => pass.warningSec ?? 0)),
    medianCaughtWarningSec: median(caught),
    falseEpisodes,
    falseEpisodesPerHour: hours > 0 ? falseEpisodes / hours : 0,
    modelRuns: sum(clips.map((clip) => clip.modelRuns)),
    skips: sum(clips.map((clip) => clip.skips)),
    busyShare:
      durationSec > 0
        ? sum(clips.map((clip) => clip.busyMs)) / (durationSec * MS_PER_SEC)
        : 0,
  };
};
