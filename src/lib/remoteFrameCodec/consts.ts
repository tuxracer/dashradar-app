/**
 * JPEG quality of a frame sent to a paired computer. High on purpose: the local
 * model reads raw pixels, and a distant vehicle is a few dozen of them, which
 * is the first detail a hard compression smears.
 */
export const REMOTE_JPEG_QUALITY = 0.9;

/** Quality of a lossy WebP frame, matched to the JPEG so the two compare. */
export const REMOTE_WEBP_QUALITY = 0.9;

/**
 * The quality at which the browser's WebP encoder stops discarding anything,
 * so the host's model reads exactly the pixels this device's own would have.
 */
export const REMOTE_LOSSLESS_QUALITY = 1;

/** The formats a frame can be sent in, in the order the picker lists them. */
export const REMOTE_FRAME_FORMATS = ["jpeg", "webp", "lossless"] as const;

/** The format in force until someone picks another. */
export const REMOTE_FRAME_FORMAT_DEFAULT = "jpeg";

/** The frame height from which a browser takes untagged video for BT.709. */
export const HD_MIN_HEIGHT = 720;
