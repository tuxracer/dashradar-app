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

/**
 * `sumPlane.wat` compiled and encoded as base64, so it ships inside the bundle
 * instead of as a file fetched at run time. A test compiles the source again
 * and fails when this no longer matches it.
 */
export const SUM_PLANE_WASM =
  "AGFzbQEAAAABCAFgBH9/f38AAwIBAAUDAQACBxACBm1lbW9yeQIAA3N1bQAACqwCAakCAgt/AXsgAkEPakFwcUEBdCENQYCABCEMAkADQCAEIANPDQFBgCBBACAN/AsAIARBAnQoAgAhBSAEQQJ0KAIEIQYCQANAIAUgBk8NASAAIAUgAWxqIQdBACEIAkADQCAIIAJPDQEgByAIav0AAAAhD0GAICAIQQF0aiEOIA4gDv0AAAAgD/2JAf2OAf0LAAAgDiAO/QAAECAP/YoB/Y4B/QsAECAIQRBqIQgMAAsLIAVBAWohBQwACwtBACEJAkADQCAJIANPDQEgCUECdCgCACEIIAlBAnQoAgQhCkEAIQsCQANAIAggCk8NASALIAhBAXQvAYAgaiELIAhBAWohCAwACwsgDCALNgIAIAxBBGohDCAJQQFqIQkMAAsLIARBAWohBAwACwsL";

/** Where `sumPlane.wat` expects its table of cell starts, in bytes. */
export const WASM_STARTS_AT = 0;

/** Where it writes its sums, and so the bytes below it that are its scratch. */
export const WASM_SUMS_AT = 65_536;

/** The most output cells a side its table of starts has room for. */
export const WASM_MAX_OUT = 1_000;

/** The widest plane its column scratch has room for. */
export const WASM_MAX_SIDE = 16_384;

/**
 * The most source rows one cell may span. Each column's running total is 16
 * bits wide, and this many rows of 255 still fit in it.
 */
export const WASM_MAX_ROWS_PER_CELL = 256;

/** Bytes past the end of a plane the module may read; it loads 16 at a time. */
export const WASM_OVERREAD = 16;

/** Bytes in one page of WebAssembly memory. */
export const WASM_PAGE_BYTES = 65_536;

/**
 * Full alpha in a pixel packed as one 32-bit value. The packing puts red in
 * the lowest byte, which is RGBA order on the little-endian machines every
 * browser this runs in uses.
 */
export const OPAQUE = 0xff000000;
