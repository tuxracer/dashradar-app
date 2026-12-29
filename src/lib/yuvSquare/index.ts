import {
  CHROMA_ZERO,
  LIMITED_CHROMA_SCALE,
  LIMITED_LUMA_BLACK,
  LIMITED_LUMA_SCALE,
  OPAQUE,
  SUM_PLANE_WASM,
  WASM_MAX_OUT,
  WASM_MAX_ROWS_PER_CELL,
  WASM_MAX_SIDE,
  WASM_OVERREAD,
  WASM_PAGE_BYTES,
  WASM_STARTS_AT,
  WASM_SUMS_AT,
  YUV_WEIGHTS,
} from "./consts";
import type { YuvAccelerator, YuvSquare } from "./types";

export * from "./consts";
export type * from "./types";

/**
 * Where each output cell's run of source samples starts, with one past the
 * last cell's at the end. The same table serves rows and columns.
 */
const cellStarts = (side: number, out: number): Uint32Array => {
  const starts = new Uint32Array(out + 1);
  for (let cell = 0; cell <= out; cell += 1) {
    starts[cell] = Math.ceil((cell * side) / out);
  }
  return starts;
};

/**
 * The sum of the samples in each cell. Summed a run at a time into a local,
 * which is several times quicker over millions of samples than looking up a
 * cell for each one.
 */
const sumPlane = (
  data: Uint8Array,
  offset: number,
  stride: number,
  step: number,
  starts: Uint32Array,
): Uint32Array => {
  const out = starts.length - 1;
  const sums = new Uint32Array(out * out);
  for (let cellY = 0; cellY < out; cellY += 1) {
    const row = cellY * out;
    for (let y = starts[cellY]; y < starts[cellY + 1]; y += 1) {
      let source = offset + y * stride;
      for (let cellX = 0; cellX < out; cellX += 1) {
        const end = offset + y * stride + starts[cellX + 1] * step;
        let sum = 0;
        for (; source < end; source += step) {
          sum += data[source];
        }
        sums[row + cellX] += sum;
      }
    }
  }
  return sums;
};

/**
 * One plane added up into `out` by `out` cells: every source sample lands in
 * exactly one cell, so nothing in the square is skipped the way a point sample
 * would skip it. `out` must not exceed `side`. `step` is the distance between
 * this plane's samples in a row, 2 for interleaved chroma. A cell's mean is
 * its sum times `perCell` for its row and again for its column.
 */
const shrinkPlane = (
  data: Uint8Array,
  offset: number,
  stride: number,
  step: number,
  side: number,
  out: number,
  accelerator: YuvAccelerator | undefined,
): { sums: Uint32Array; perCell: Float64Array } => {
  const starts = cellStarts(side, out);
  const perCell = new Float64Array(out);
  for (let cell = 0; cell < out; cell += 1) {
    perCell[cell] = 1 / (starts[cell + 1] - starts[cell]);
  }
  const fast =
    step === 1
      ? accelerator?.sum(data, offset, stride, side, starts)
      : undefined;
  return {
    // Copied, since the accelerator writes the next plane's sums over these.
    sums: fast ? fast.slice() : sumPlane(data, offset, stride, step, starts),
    perCell,
  };
};

/**
 * Load the WebAssembly version of the summing loop, which adds sixteen
 * samples at a time. `size` is the largest output it will be asked for.
 * Rejects where the browser cannot run it, which leaves the plain loop.
 */
export const loadYuvAccelerator = async (
  size: number,
): Promise<YuvAccelerator> => {
  const bytes = Uint8Array.from(atob(SUM_PLANE_WASM), (char) =>
    char.charCodeAt(0),
  );
  const { instance } = await WebAssembly.instantiate(bytes);
  const { memory, sum } = instance.exports;
  if (!(memory instanceof WebAssembly.Memory) || typeof sum !== "function") {
    throw new Error("The summing module is missing its exports");
  }
  // The frame sits after the module's own scratch and the sums it writes.
  const planesAt = WASM_SUMS_AT + size * size * 4;
  const reserve = (end: number) => {
    const short = end - memory.buffer.byteLength;
    if (short > 0) {
      memory.grow(Math.ceil(short / WASM_PAGE_BYTES));
    }
  };
  return {
    planes: (wanted) => {
      reserve(planesAt + wanted + WASM_OVERREAD);
      return new Uint8Array(memory.buffer, planesAt, wanted);
    },
    sum: (data, offset, stride, side, starts) => {
      const out = starts.length - 1;
      if (
        data.buffer !== memory.buffer ||
        out > size ||
        out > WASM_MAX_OUT ||
        side > WASM_MAX_SIDE ||
        side > out * WASM_MAX_ROWS_PER_CELL
      ) {
        return undefined;
      }
      new Uint32Array(memory.buffer, WASM_STARTS_AT, starts.length).set(starts);
      sum(data.byteOffset + offset, stride, side, out);
      return new Uint32Array(memory.buffer, WASM_SUMS_AT, out * out);
    },
  };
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
  accelerator?: YuvAccelerator,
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
    accelerator,
  );
  const u = shrinkPlane(
    data,
    uPlane.offset,
    uPlane.stride,
    step,
    chromaSide,
    chromaOut,
    accelerator,
  );
  const v = shrinkPlane(
    data,
    vPlane.offset + (interleaved ? 1 : 0),
    vPlane.stride,
    step,
    chromaSide,
    chromaOut,
    accelerator,
  );

  const { redCr, greenCb, greenCr, blueCb } = YUV_WEIGHTS[matrix];
  const lumaBlack = fullRange ? 0 : LIMITED_LUMA_BLACK;
  const lumaScale = fullRange ? 1 : LIMITED_LUMA_SCALE;
  const chromaScale = fullRange ? 1 : LIMITED_CHROMA_SCALE;
  // Which chroma cell each output row and column reads.
  const chromaCell = new Uint16Array(size);
  for (let i = 0; i < size; i += 1) {
    chromaCell[i] = Math.floor((i * chromaOut) / size);
  }
  const rgba = new Uint8ClampedArray(size * size * 4);
  // Written a whole pixel at a time, rounded and clamped by hand: storing
  // fractions into a clamped array a channel at a time cost several times more.
  const packed = new Uint32Array(rgba.buffer);
  const lumaSums = luma.sums;
  const lumaPer = luma.perCell;
  const uSums = u.sums;
  const vSums = v.sums;
  const chromaPerCell = u.perCell;
  const lumaOffset = lumaBlack * lumaScale - 0.5;
  const chromaOffset = CHROMA_ZERO * chromaScale;
  const opaque = OPAQUE;
  let pixel = 0;
  for (let y = 0; y < size; y += 1) {
    const lumaPerRow = lumaPer[y] * lumaScale;
    const chromaY = chromaCell[y];
    const chromaRow = chromaY * chromaOut;
    const chromaPerRow = chromaPerCell[chromaY] * chromaScale;
    for (let x = 0; x < size; x += 1) {
      const chroma = chromaRow + chromaCell[x];
      const chromaPer = chromaPerRow * chromaPerCell[chromaCell[x]];
      const level = lumaSums[pixel] * lumaPerRow * lumaPer[x] - lumaOffset;
      const cb = uSums[chroma] * chromaPer - chromaOffset;
      const cr = vSums[chroma] * chromaPer - chromaOffset;
      const red = (level + redCr * cr) | 0;
      const green = (level - greenCb * cb - greenCr * cr) | 0;
      const blue = (level + blueCb * cb) | 0;
      packed[pixel] =
        opaque |
        ((blue < 0 ? 0 : blue > 255 ? 255 : blue) << 16) |
        ((green < 0 ? 0 : green > 255 ? 255 : green) << 8) |
        (red < 0 ? 0 : red > 255 ? 255 : red);
      pixel += 1;
    }
  }
  return rgba;
};
