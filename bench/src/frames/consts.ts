/** Edge of the canvas the test card is drawn on, twice the model input. */
export const TEST_CARD_SIZE = 1_024;

/** Seed for the test card's grain, so every device draws the same card. */
export const TEST_CARD_SEED = 0x5eed_cafe;

/** Most frames the page will hold; each is about a megabyte decoded. */
export const MAX_FRAMES = 300;

/** How far into a video the first frame is taken, past any black lead-in. */
export const VIDEO_FIRST_FRAME_SEC = 0.5;

/** Longest wait for a video to seek before that frame is given up on. */
export const VIDEO_SEEK_TIMEOUT_MS = 10_000;
