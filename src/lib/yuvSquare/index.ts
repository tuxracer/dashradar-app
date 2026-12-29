import {
  CHROMA_ZERO,
  LIMITED_CHROMA_SCALE,
  LIMITED_LUMA_BLACK,
  LIMITED_LUMA_SCALE,
  YUV_WEIGHTS,
} from "./consts";
import type { YuvSquare } from "./types";

export * from "./consts";
export type * from "./types";

/**
 * Shrink one plane to `out` by `out` by averaging: every source sample lands
 * in exactly one output cell, so nothing in the square is skipped the way a
 * point sample would skip it. `out` must not exceed `side`. `step` is the
 * distance between this plane's samples in a row, 2 for interleaved chroma.
 */
const shrinkPlane = (
  data: Uint8Array,
  offset: number,
  stride: number,
  step: number,
  side: number,
  out: number,
): Float32Array => {
  const cell = new Uint16Array(side);
  const perCell = new Uint16Array(out);
  for (let i = 0; i < side; i += 1) {
    cell[i] = Math.min(out - 1, Math.floor((i * out) / side));
    perCell[cell[i]] += 1;
  }
  const sums = new Float32Array(out * out);
  for (let y = 0; y < side; y += 1) {
    const row = cell[y] * out;
    const source = offset + y * stride;
    for (let x = 0; x < side; x += 1) {
      sums[row + cell[x]] += data[source + x * step];
    }
  }
  for (let y = 0; y < out; y += 1) {
    for (let x = 0; x < out; x += 1) {
      sums[y * out + x] /= perCell[y] * perCell[x];
    }
  }
  return sums;
};

/**
 * A camera frame's square as `size` by `size` RGBA pixels, shrunk by averaging
 * and converted with the frame's own matrix and range. For reading camera
 * pixels without a canvas, which on some phones stalls on every read. The
 * square must be at least `size` on a side: this never enlarges.
 */
export const rgbaFromYuv = (
  { data, layout, format, side, matrix, fullRange }: YuvSquare,
  size: number,
): Uint8ClampedArray<ArrayBuffer> => {
  const chromaSide = side / 2;
  // A square under twice `size` has fewer chroma samples than output pixels.
  const chromaOut = Math.min(size, chromaSide);
  const [lumaPlane, uPlane, vPlane = uPlane] = layout;
  const interleaved = format === "NV12";
  const step = interleaved ? 2 : 1;
  const luma = shrinkPlane(
    data,
    lumaPlane.offset,
    lumaPlane.stride,
    1,
    side,
    size,
  );
  const u = shrinkPlane(
    data,
    uPlane.offset,
    uPlane.stride,
    step,
    chromaSide,
    chromaOut,
  );
  const v = shrinkPlane(
    data,
    vPlane.offset + (interleaved ? 1 : 0),
    vPlane.stride,
    step,
    chromaSide,
    chromaOut,
  );

  const { redCr, greenCb, greenCr, blueCb } = YUV_WEIGHTS[matrix];
  const lumaBlack = fullRange ? 0 : LIMITED_LUMA_BLACK;
  const lumaScale = fullRange ? 1 : LIMITED_LUMA_SCALE;
  const chromaScale = fullRange ? 1 : LIMITED_CHROMA_SCALE;
  const rgba = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const chromaRow = Math.floor((y * chromaOut) / size) * chromaOut;
    for (let x = 0; x < size; x += 1) {
      const chroma = chromaRow + Math.floor((x * chromaOut) / size);
      const level = (luma[y * size + x] - lumaBlack) * lumaScale;
      const cb = (u[chroma] - CHROMA_ZERO) * chromaScale;
      const cr = (v[chroma] - CHROMA_ZERO) * chromaScale;
      const pixel = (y * size + x) * 4;
      rgba[pixel] = level + redCr * cr;
      rgba[pixel + 1] = level - greenCb * cb - greenCr * cr;
      rgba[pixel + 2] = level + blueCb * cb;
      rgba[pixel + 3] = 255;
    }
  }
  return rgba;
};
