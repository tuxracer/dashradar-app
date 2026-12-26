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

/** Outline weight of a box on screen, held constant however far in the view is. */
export const EDITOR_BOX_STROKE_PX = 2;
