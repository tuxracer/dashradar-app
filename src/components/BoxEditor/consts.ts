/** How far the picture can be magnified, which is what makes a distant vehicle a target a finger can box. */
export const EDITOR_MAX_ZOOM = 8;

/** How much one notch of a mouse wheel zooms, for drawing on a desktop. */
export const EDITOR_WHEEL_ZOOM_STEP = 1.25;

/**
 * How far a pointer may travel, in screen pixels, and still count as a tap
 * instead of the start of a box.
 */
export const EDITOR_TAP_SLOP_PX = 8;

/**
 * Smallest box a drag can leave, in screen pixels a side. Measured on screen
 * and not on the picture, so zooming in is what allows a smaller one.
 */
export const EDITOR_MIN_BOX_PX = 10;

/**
 * How near a selected box's corner a finger must land, in screen pixels, to
 * take hold of it. Sized for a fingertip, not for the mark that is drawn.
 */
export const EDITOR_HANDLE_REACH_PX = 24;

/** Side of the square drawn on each corner of the selected box, in pixels. */
export const EDITOR_HANDLE_PX = 10;

/** Outline weight of a box, in screen pixels. */
export const EDITOR_BOX_STROKE_PX = 2;
