import type { ContactDirection } from "@/lib/radarSignal";

/**
 * The meter thresholds live with the signal math (src/lib/radarSignal);
 * re-exported so this module keeps being the one import for meter UI.
 */
export { ALERT_THRESHOLD, CONTACT_THRESHOLD } from "@/lib/radarSignal";

/**
 * Decimal places shown for a raw model score (the raw-confidence developer
 * option), e.g. "0.87".
 */
export const RAW_CONFIDENCE_DECIMALS = 2;

/**
 * Where a detection is, as it reads after the class name ("police on your
 * left") or alone on the line under the brackets. CSS supplies the uppercase.
 */
export const DIRECTION_PHRASE: Readonly<Record<ContactDirection, string>> = {
  left: "on your left",
  ahead: "ahead",
  right: "on your right",
};

/**
 * How often the idle heartbeat checks whether the detector answered a frame, in
 * milliseconds. Half the pacing floor, so no answer is missed; the screen only
 * redraws on the polls that find one.
 */
export const HEARTBEAT_POLL_MS = 500;
