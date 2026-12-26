import type { HudModel } from "@/lib/detection";
import type { NormalizedBox } from "@/types";
import type { ContactDirection } from "./types";
import {
  ALERT_THRESHOLD,
  CONTACT_THRESHOLD,
  DECAY_PER_SEC,
  DIRECTION_LEFT_MAX,
  DIRECTION_RIGHT_MIN,
  SIGNAL_HIGH_COLOR,
  SIGNAL_LOW_COLOR,
} from "./consts";

export * from "./types";
export * from "./consts";

/** Clamp a number into the inclusive [0, 1] range. */
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** Linear interpolation between a and b by t in [0, 1]. */
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Interpolate two [r, g, b] triples into a CSS `rgb(...)` string. */
const mixColor = (
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  t: number,
): string => {
  const r = Math.round(lerp(from[0], to[0], t));
  const g = Math.round(lerp(from[1], to[1], t));
  const b = Math.round(lerp(from[2], to[2], t));
  return `rgb(${r}, ${g}, ${b})`;
};

/**
 * Remap a raw score onto the meter's signal band: at or below `floor` reads as
 * zero, and the rest stretches over the full range. The floor is the
 * confidence threshold in force, never a constant of the meter's own: with
 * any other value a detection that cleared the threshold can read as no
 * signal, so it is saved and counted while the glass shows nothing.
 */
export const signalFromScore = (score: number, floor: number): number => {
  if (score <= floor || floor >= 1) {
    return 0;
  }
  return clamp01((score - floor) / (1 - floor));
};

/** Which third of the frame a contact's box center falls in. */
export const contactDirection = (box: NormalizedBox): ContactDirection => {
  const centerX = (box.xmin + box.xmax) / 2;
  if (centerX <= DIRECTION_LEFT_MAX) {
    return "left";
  }
  if (centerX >= DIRECTION_RIGHT_MIN) {
    return "right";
  }
  return "ahead";
};

/**
 * Highest detection score in a HUD frame, before the meter's remap. What the
 * raw-confidence option shows.
 */
export const hudScore = (hud: HudModel | undefined): number =>
  hud?.top?.score ?? 0;

/** The frame's highest score, remapped so the meter uses its full range. */
export const hudSignal = (hud: HudModel | undefined, floor: number): number =>
  signalFromScore(hudScore(hud), floor);

/**
 * One peak-hold + decay step. The value snaps up to `raw` instantly and eases
 * back down at DECAY_PER_SEC per second when `raw` is lower. Clamped to [0, 1].
 */
export const decayPeak = (prev: number, raw: number, dtSec: number): number =>
  clamp01(Math.max(raw, prev - DECAY_PER_SEC * dtSec));

/** Bracket color at a signal level in [0, 1], interpolated amber to red. */
export const signalColor = (level: number): string =>
  mixColor(SIGNAL_LOW_COLOR, SIGNAL_HIGH_COLOR, clamp01(level));

/** The meter's cross-frame state: the peak-held level and what it is naming. */
export type MeterState = {
  /** Peak-held meter level in [0, 1], decaying toward the live signal. */
  level: number;
  /**
   * The class the status word is naming, held across the decay tail: the live
   * label clears the instant the raw signal does, while the peak-held level is
   * still above zero, and the word must not snap back while the brackets hold.
   */
  heldLabel: string | undefined;
  /** Where the detection was, held across the decay tail like the label. */
  heldDirection: ContactDirection | undefined;
};

/** The meter's state before any signal has registered. */
export const initialMeterState = (): MeterState => ({
  level: 0,
  heldLabel: undefined,
  heldDirection: undefined,
});

/** What one meter step says the display should show. */
export type MeterDisplay = {
  /** Peak-held level driving how tight the brackets close and their color. */
  level: number;
  /** Whether the meter registers a contact (the brackets leave idle). */
  hasSignal: boolean;
  /** Whether the brackets have closed into a full frame. */
  alert: boolean;
  /** Whether the contact card is shown (a contact exists and the meter is live). */
  contactShown: boolean;
  /** The class name to display, surviving the decay tail. */
  heldLabel: string | undefined;
  /** The side to display, surviving the decay tail. */
  heldDirection: ContactDirection | undefined;
};

/**
 * One step of the meter's display state machine: peak-hold decay, the held-label
 * rule, and the threshold gates. Pure, so the rendering loop is nothing but
 * step, write, park. The quiescence test stays the caller's, since only it knows
 * the raw signal.
 */
export const stepMeter = (
  state: MeterState,
  inputs: {
    /** Live signal in [0, 1] (hudSignal). */
    signal: number;
    /** Class label of the live detection, if any. */
    detectedLabel: string | undefined;
    /** Which side the live detection is on, if any. */
    direction: ContactDirection | undefined;
    /** Whether a contact image exists to show. */
    contactPresent: boolean;
  },
  dtSec: number,
): { state: MeterState; display: MeterDisplay } => {
  const level = decayPeak(state.level, inputs.signal, dtSec);
  const heldLabel =
    inputs.detectedLabel !== undefined
      ? inputs.detectedLabel
      : level === 0
        ? undefined
        : state.heldLabel;
  const heldDirection =
    inputs.direction !== undefined
      ? inputs.direction
      : level === 0
        ? undefined
        : state.heldDirection;
  return {
    state: { level, heldLabel, heldDirection },
    display: {
      level,
      hasSignal: level >= CONTACT_THRESHOLD,
      alert: level >= ALERT_THRESHOLD,
      contactShown: inputs.contactPresent && level > 0,
      heldLabel,
      heldDirection,
    },
  };
};
