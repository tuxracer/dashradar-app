import { CONFIDENCE_THRESHOLD } from "@/lib/detection";

/**
 * Peak-hold falloff per second. Results land a second or more apart, so this has
 * to be slow enough for the peak to bridge consecutive ones or the meter
 * whipsaws on score jitter. Attack stays instant: latch on fast, fall off slow.
 */
export const DECAY_PER_SEC = 0.15;

/**
 * Scores at or below this map to zero, so the meter spends its range on the band
 * that can arrive. Imported rather than copied: below the threshold wastes the
 * bottom of the range, above it reads real detections as no signal.
 */
export const SIGNAL_FLOOR = CONFIDENCE_THRESHOLD;

/**
 * Bracket color at the weakest signal (amber, the app accent), as an [r, g, b]
 * triple. Never green: every signal on the meter is a detection, and green
 * reads as all clear.
 */
export const SIGNAL_LOW_COLOR: readonly [number, number, number] = [
  255, 179, 64,
];

/** Bracket color at full signal (red), as an [r, g, b] triple. */
export const SIGNAL_HIGH_COLOR: readonly [number, number, number] = [
  255, 90, 60,
];

/** Box center-x at or below this fraction reads as a left contact. */
export const DIRECTION_LEFT_MAX = 1 / 3;

/** Box center-x at or above this fraction reads as a right contact. */
export const DIRECTION_RIGHT_MIN = 2 / 3;

/**
 * Signal level at or above which the brackets close into a full frame, marking
 * a strong signal.
 */
export const ALERT_THRESHOLD = 0.8;

/**
 * Where the meter registers a contact and the status word leaves SCANNING. Just
 * above zero, so the idle meter stays quiet and any real signal registers at once.
 */
export const CONTACT_THRESHOLD = 0.01;
