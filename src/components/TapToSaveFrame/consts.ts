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

/**
 * When each ring of the ripple sets off, in milliseconds after the tap. Three
 * rings a beat apart are what make it read as water and not as one flash.
 */
export const RIPPLE_DELAYS_MS = [0, 180, 360] as const;

/** Width of each ring's line, in CSS pixels, held constant as the ring grows. */
export const RIPPLE_STROKE_PX = 3;

/**
 * Marks the element showing the picture the detector is reading, when a view
 * puts one on the glass. While one is, only a tap on the picture itself saves.
 */
export const FEED_PICTURE_ATTRIBUTE = "data-feed-picture";
