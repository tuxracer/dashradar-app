/**
 * JPEG quality of a frame sent to a paired computer. High on purpose: the local
 * model reads raw pixels, and a distant vehicle is a few dozen of them, which
 * is the first detail a hard compression smears.
 */
export const REMOTE_JPEG_QUALITY = 0.9;

/** The frame height from which a browser takes untagged video for BT.709. */
export const HD_MIN_HEIGHT = 720;
