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
  // Where each output cell's run of source samples starts, and one past the last.
  const start = new Uint32Array(out + 1);
  for (let cell = 0; cell <= out; cell += 1) {
    start[cell] = Math.ceil((cell * side) / out);
  }
  // Summed a run at a time into a local, which is several times quicker over
  // millions of samples than looking up a cell for each one.
  const sums = new Uint32Array(out * out);
  for (let cellY = 0; cellY < out; cellY += 1) {
    const row = cellY * out;
    for (let y = start[cellY]; y < start[cellY + 1]; y += 1) {
      let source = offset + y * stride;
      for (let cellX = 0; cellX < out; cellX += 1) {
        const end = offset + y * stride + start[cellX + 1] * step;
        let sum = 0;
        for (; source < end; source += step) {
          sum += data[source];
        }
        sums[row + cellX] += sum;
      }
    }
  }
  const means = new Float32Array(out * out);
  for (let cellY = 0; cellY < out; cellY += 1) {
    const rows = start[cellY + 1] - start[cellY];
    for (let cellX = 0; cellX < out; cellX += 1) {
      means[cellY * out + cellX] =
        sums[cellY * out + cellX] / (rows * (start[cellX + 1] - start[cellX]));
    }
  }
  return means;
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
