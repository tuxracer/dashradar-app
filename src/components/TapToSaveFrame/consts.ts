/**
 * How long the confirmation is on the glass, in milliseconds. Matches the
 * capture-badge animation in globals.css, which fades it out by the end.
 */
export const CAPTURE_NOTICE_MS = 1_400;

/**
 * Elements whose taps belong to themselves. A tap on the settings gear opens
 * settings; it must not also save a frame.
 */
export const INTERACTIVE_SELECTOR = "button, a, input, select, textarea, label";
