/**
 * Tiles along each edge of the wave. A look for the eye, coarser than the
 * patches the model cuts its input into, which would be too fine to follow.
 */
export const PATCH_WAVE_GRID = 16;

/**
 * Share of the wave's run spent crossing the picture; the rest is how long
 * each tile's flash lasts, so the last tile finishes as the run does.
 */
export const PATCH_WAVE_TRAVEL = 0.75;

/** Fill of a tile the wave has not reached, dimming the picture under it. */
export const PATCH_WAVE_VEIL = "rgba(4, 4, 6, 0.62)";

/** The flash's color as RGB channels, given an alpha per tile. */
export const PATCH_WAVE_RGB = "255, 176, 0";

/** A tile's fill opacity at the instant the wave reaches it. */
export const PATCH_WAVE_PEAK_ALPHA = 0.45;
