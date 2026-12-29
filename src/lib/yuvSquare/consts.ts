/** Chroma's zero point: U and V are stored offset by this much. */
export const CHROMA_ZERO = 128;

/** Black in broadcast-range luma. */
export const LIMITED_LUMA_BLACK = 16;

/** Broadcast-range luma spans 16 to 235, and chroma 16 to 240. */
export const LIMITED_LUMA_SCALE = 255 / 219;
export const LIMITED_CHROMA_SCALE = 255 / 224;

/** What Cr adds to red, Cb and Cr take from green, and Cb adds to blue. */
export const YUV_WEIGHTS = {
  bt601: { redCr: 1.402, greenCb: 0.344136, greenCr: 0.714136, blueCb: 1.772 },
  bt709: { redCr: 1.5748, greenCb: 0.1873, greenCr: 0.4681, blueCb: 1.8556 },
} as const;
