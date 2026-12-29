// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import wabt from "wabt";
import { loadYuvAccelerator, rgbaFromYuv, SUM_PLANE_WASM } from ".";
import type { YuvAccelerator, YuvSquare } from ".";

/** An I420 square whose planes are filled by the given functions of position. */
const i420 = (
  side: number,
  fill: {
    y: (x: number, row: number) => number;
    u?: (x: number, row: number) => number;
    v?: (x: number, row: number) => number;
  },
  overrides: Partial<YuvSquare> = {},
): YuvSquare => {
  const half = side / 2;
  // A stride wider than the plane, as a real frame's rows are often padded.
  const stride = side + 6;
  const chromaStride = half + 3;
  const data = new Uint8Array(stride * side + 2 * chromaStride * half);
  const uOffset = stride * side;
  const vOffset = uOffset + chromaStride * half;
  for (let row = 0; row < side; row += 1) {
    for (let x = 0; x < side; x += 1) {
      data[row * stride + x] = fill.y(x, row);
    }
  }
  for (let row = 0; row < half; row += 1) {
    for (let x = 0; x < half; x += 1) {
      data[uOffset + row * chromaStride + x] = fill.u?.(x, row) ?? 128;
      data[vOffset + row * chromaStride + x] = fill.v?.(x, row) ?? 128;
    }
  }
  return {
    data,
    layout: [
      { offset: 0, stride },
      { offset: uOffset, stride: chromaStride },
      { offset: vOffset, stride: chromaStride },
    ],
    format: "I420",
    side,
    matrix: "bt601",
    fullRange: true,
    ...overrides,
  };
};

/** The same picture with its two chroma planes interleaved into one. */
const asNv12 = (square: YuvSquare): YuvSquare => {
  const half = square.side / 2;
  const [luma, u, v] = square.layout;
  const lumaBytes = luma.stride * square.side;
  const stride = half * 2 + 4;
  const data = new Uint8Array(lumaBytes + stride * half);
  data.set(square.data.subarray(0, lumaBytes));
  for (let row = 0; row < half; row += 1) {
    for (let x = 0; x < half; x += 1) {
      data[lumaBytes + row * stride + x * 2] =
        square.data[u.offset + row * u.stride + x];
      data[lumaBytes + row * stride + x * 2 + 1] =
        square.data[v.offset + row * v.stride + x];
    }
  }
  return {
    ...square,
    data,
    format: "NV12",
    layout: [luma, { offset: lumaBytes, stride }],
  };
};

const pixel = (rgba: Uint8ClampedArray, size: number, x: number, y: number) => [
  ...rgba.subarray((y * size + x) * 4, (y * size + x) * 4 + 4),
];

describe("rgbaFromYuv", () => {
  it("turns gray into gray, opaque, in either range", () => {
    const full = rgbaFromYuv(i420(8, { y: () => 100 }), 4);
    expect(pixel(full, 4, 2, 1)).toEqual([100, 100, 100, 255]);
    const limited = rgbaFromYuv(
      i420(8, { y: () => 235 }, { fullRange: false }),
      4,
    );
    expect(pixel(limited, 4, 0, 0)).toEqual([255, 255, 255, 255]);
    const black = rgbaFromYuv(
      i420(8, { y: () => 16 }, { fullRange: false }),
      4,
    );
    expect(pixel(black, 4, 3, 3)).toEqual([0, 0, 0, 255]);
  });

  it("converts a known color with the matrix the frame names", () => {
    // Pure red in broadcast-range BT.601 and in BT.709.
    const red601 = rgbaFromYuv(
      i420(4, { y: () => 81, u: () => 90, v: () => 240 }, { fullRange: false }),
      4,
    );
    const [r, g, b] = pixel(red601, 4, 1, 1);
    expect(r).toBeGreaterThan(250);
    expect(g).toBeLessThan(5);
    expect(b).toBeLessThan(5);
    const red709 = rgbaFromYuv(
      i420(
        4,
        { y: () => 63, u: () => 102, v: () => 240 },
        { fullRange: false, matrix: "bt709" },
      ),
      4,
    );
    const [r709, g709, b709] = pixel(red709, 4, 1, 1);
    expect(r709).toBeGreaterThan(250);
    expect(g709).toBeLessThan(5);
    expect(b709).toBeLessThan(5);
  });

  it("averages every source pixel into the one it shrinks to", () => {
    // One bright pixel in each 4x4 block: a point sample would miss most.
    const rgba = rgbaFromYuv(
      i420(16, { y: (x, row) => (x % 4 === 3 && row % 4 === 3 ? 160 : 0) }),
      4,
    );
    expect(pixel(rgba, 4, 0, 0)[0]).toBe(10);
    expect(pixel(rgba, 4, 3, 2)[0]).toBe(10);
  });

  it("keeps left and right, and top and bottom, where they were", () => {
    const rgba = rgbaFromYuv(
      i420(16, { y: (x, row) => (x < 8 ? 50 : 200) + (row < 8 ? 0 : 20) }),
      4,
    );
    expect(pixel(rgba, 4, 0, 0)[0]).toBe(50);
    expect(pixel(rgba, 4, 3, 0)[0]).toBe(200);
    expect(pixel(rgba, 4, 0, 3)[0]).toBe(70);
  });

  it("reads interleaved chroma as the same picture", () => {
    const square = i420(16, {
      y: (x, row) => 40 + x * 5 + row,
      u: (x) => 90 + x * 6,
      v: (_, row) => 200 - row * 7,
    });
    expect(rgbaFromYuv(asNv12(square), 8)).toEqual(rgbaFromYuv(square, 8));
  });

  it("covers a square with fewer chroma samples than output pixels", () => {
    // A 6 pixel square has 3 chroma samples a side for 4 output pixels.
    const rgba = rgbaFromYuv(
      i420(6, { y: () => 120, u: (x) => (x === 0 ? 60 : 128) }),
      4,
    );
    // Left column takes the tinted sample, the right is neutral.
    expect(pixel(rgba, 4, 0, 0)[2]).toBeLessThan(120);
    expect(pixel(rgba, 4, 3, 3)).toEqual([120, 120, 120, 255]);
  });
});

describe("loadYuvAccelerator", () => {
  /** A square of noise, which leaves no two cells alike to hide a slip. */
  const noise = (side: number) => {
    let seed = side;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
      return seed >> 16;
    };
    return i420(side, { y: next, u: next, v: next });
  };

  /** The same square held in the accelerator's memory, and a count of its use. */
  const held = (accelerator: YuvAccelerator, square: YuvSquare) => {
    const data = accelerator.planes(square.data.byteLength);
    data.set(square.data);
    let used = 0;
    const counted: YuvAccelerator = {
      planes: accelerator.planes,
      sum: (...args) => {
        const sums = accelerator.sum(...args);
        used += sums ? 1 : 0;
        return sums;
      },
    };
    return { square: { ...square, data }, counted, used: () => used };
  };

  it.each([
    // The camera's own case, then widths that end part-way through a vector,
    // and one whose chroma has fewer samples than the output.
    [2_160, 512],
    [1_002, 512],
    [600, 512],
    [38, 8],
  ])(
    "gives the plain loop's pixels for a %i square at %i",
    async (side, size) => {
      const accelerator = await loadYuvAccelerator(512);
      const square = noise(side);
      const inMemory = held(accelerator, square);
      const fast = rgbaFromYuv(inMemory.square, size, inMemory.counted);
      expect(inMemory.used()).toBe(3);
      expect(fast).toEqual(rgbaFromYuv(square, size));
    },
  );

  it("leaves a square outside its memory, and interleaved chroma, to the plain loop", async () => {
    const accelerator = await loadYuvAccelerator(512);
    const square = noise(64);
    const outside = held(accelerator, square);
    expect(rgbaFromYuv(square, 16, outside.counted)).toEqual(
      rgbaFromYuv(square, 16),
    );
    expect(outside.used()).toBe(0);

    const interleaved = held(accelerator, asNv12(square));
    expect(rgbaFromYuv(interleaved.square, 16, interleaved.counted)).toEqual(
      rgbaFromYuv(square, 16),
    );
    // Only the luma plane is one it can take.
    expect(interleaved.used()).toBe(1);
  });

  it("is the compiled form of the source beside it", async () => {
    const source = readFileSync(
      new URL("./sumPlane.wat", import.meta.url),
      "utf8",
    );
    const compiler = await wabt();
    const { buffer } = compiler
      .parseWat("sumPlane.wat", source, { simd: true, bulk_memory: true })
      .toBinary({});
    expect(Buffer.from(buffer).toString("base64")).toBe(SUM_PLANE_WASM);
  });
});
