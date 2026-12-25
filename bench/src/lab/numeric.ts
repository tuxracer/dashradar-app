import {
  BACKBONE_WIDTH,
  CONV_CHANNELS,
  CONV_MAP,
  HEAD_COUNT,
  HEAD_DIM,
  MLP_RATIO,
  PROJECTOR_IN,
  PROJECTOR_IN_SMALL,
  PROJECTOR_OUT,
  VERIFY_EDGE_SAMPLES,
  VERIFY_SAMPLES,
  WINDOW_COUNT,
  WINDOW_PATCHES,
} from "./consts";
import type { Precision, Shapes, Verdict } from "./types";

const SUPPORTED_SCALES = [1, 0.5, 0.25];

/** Head width must stay a multiple of 16 for the attention kernels, which bounds the scale at 0.25. */
export const shapesFor = (requestedScale: number | undefined): Shapes => {
  const scale = SUPPORTED_SCALES.includes(requestedScale ?? 1)
    ? (requestedScale ?? 1)
    : 1;
  const window = WINDOW_PATCHES * scale + 1;
  const width = BACKBONE_WIDTH * scale;
  const convMap = scale === 1 ? CONV_MAP : CONV_MAP / 2;
  return {
    scale,
    tokens: window * WINDOW_COUNT,
    window,
    windows: WINDOW_COUNT,
    width,
    hidden: width * MLP_RATIO,
    heads: HEAD_COUNT,
    headDim: HEAD_DIM * scale,
    convChannels: CONV_CHANNELS * scale,
    convMap,
    projPixels: convMap * convMap,
    projIn: PROJECTOR_IN * scale,
    projInSmall: PROJECTOR_IN_SMALL * scale,
    projOut: PROJECTOR_OUT * scale,
  };
};

/** mulberry32: small, seedable, and identical on every engine. */
export const createRng = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const hashKey = (key: string): number => {
  let hash = 2_166_136_261;
  for (let i = 0; i < key.length; i++) {
    hash = Math.imul(hash ^ key.charCodeAt(i), 16_777_619);
  }
  return hash >>> 0;
};

/** Uniform values in [-amplitude, amplitude], seeded by name so every variant of a group sees the same data. */
export const randomArray = (
  key: string,
  count: number,
  amplitude: number,
  offset = 0,
): Float32Array => {
  const rng = createRng(hashKey(key));
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = offset + (rng() * 2 - 1) * amplitude;
  }
  return out;
};

const scratchFloat = new Float32Array(1);
const scratchBits = new Uint32Array(scratchFloat.buffer);

const F16_EXPONENT_MASK = 0x7c00;

/** IEEE round-to-nearest-even, the rounding a GPU applies when it stores an f32 into an f16. */
export const toF16Bits = (value: number): number => {
  scratchFloat[0] = value;
  const bits = scratchBits[0] ?? 0;
  const sign = (bits >>> 16) & 0x8000;
  const exponent = (bits >>> 23) & 0xff;
  const mantissa = bits & 0x7f_ffff;
  if (exponent === 0xff) {
    return sign | F16_EXPONENT_MASK | (mantissa === 0 ? 0 : 0x200);
  }
  const halfExponent = exponent - 127 + 15;
  if (halfExponent >= 31) return sign | F16_EXPONENT_MASK;
  if (halfExponent <= 0) {
    if (halfExponent < -10) return sign;
    const full = mantissa | 0x80_0000;
    const shift = 14 - halfExponent;
    const kept = full >>> shift;
    const dropped = full & ((1 << shift) - 1);
    const halfway = 1 << (shift - 1);
    const roundUp =
      dropped > halfway || (dropped === halfway && (kept & 1) === 1);
    return sign | (kept + (roundUp ? 1 : 0));
  }
  const kept = (halfExponent << 10) | (mantissa >>> 13);
  const dropped = mantissa & 0x1fff;
  const roundUp = dropped > 0x1000 || (dropped === 0x1000 && (kept & 1) === 1);
  // A carry out of the mantissa lands in the exponent, which is the right answer.
  return sign | (kept + (roundUp ? 1 : 0));
};

export const fromF16Bits = (bits: number): number => {
  const sign = (bits & 0x8000) === 0 ? 1 : -1;
  const exponent = (bits >>> 10) & 0x1f;
  const mantissa = bits & 0x3ff;
  if (exponent === 0) return sign * mantissa * 2 ** -24;
  if (exponent === 31) return mantissa === 0 ? sign * Infinity : NaN;
  return sign * (1 + mantissa / 1_024) * 2 ** (exponent - 15);
};

export const isHalf = (precision: Precision): boolean => precision !== "f32";

export const bytesPerElement = (precision: Precision): number =>
  isHalf(precision) ? 2 : 4;

export const encodeHalf = (values: Float32Array): Uint16Array => {
  // Padded to a whole number of 4-byte words, which buffer sizes and writes need.
  const out = new Uint16Array(values.length + (values.length % 2));
  for (let i = 0; i < values.length; i++) out[i] = toF16Bits(values[i] ?? 0);
  return out;
};

export const decodeHalf = (bits: Uint16Array): Float32Array => {
  const out = new Float32Array(bits.length);
  for (let i = 0; i < bits.length; i++) out[i] = fromF16Bits(bits[i] ?? 0);
  return out;
};

export const decodeBytes = (
  bytes: ArrayBuffer,
  precision: Precision,
): Float32Array =>
  isHalf(precision)
    ? decodeHalf(new Uint16Array(bytes))
    : new Float32Array(bytes);

/** Output indices to check: an even jittered spread plus both ends, where tiling bugs show. */
export const sampleIndices = (total: number): number[] => {
  const rng = createRng(total);
  const picked = new Set<number>();
  const spread = Math.min(VERIFY_SAMPLES, total);
  for (let i = 0; i < spread; i++) {
    picked.add(Math.min(total - 1, Math.floor(((i + rng()) * total) / spread)));
  }
  const edge = Math.min(VERIFY_EDGE_SAMPLES, total);
  for (let i = 0; i < edge; i++) {
    picked.add(i);
    picked.add(total - 1 - i);
  }
  return [...picked].sort((a, b) => a - b);
};

/** `count` integers from 0 to `total - 1` inclusive, evenly spread and including both ends. */
export const spreadIndices = (total: number, count: number): number[] => {
  const n = Math.min(count, total);
  const picked = new Set<number>();
  for (let i = 0; i < n; i++) {
    picked.add(n === 1 ? 0 : Math.round((i * (total - 1)) / (n - 1)));
  }
  return [...picked];
};

/** A NaN or infinity anywhere fails the check, since `Math.max` would hide it. */
export const compare = (
  actual: ArrayLike<number>,
  expected: ArrayLike<number>,
  tolerance: number,
): Verdict => {
  let maxAbsError = 0;
  let ok = actual.length === expected.length && actual.length > 0;
  for (let i = 0; i < expected.length; i++) {
    const got = actual[i] ?? NaN;
    const want = expected[i] ?? NaN;
    const error = Math.abs(got - want);
    if (!Number.isFinite(error)) {
      return { maxAbsError: Infinity, ok: false };
    }
    if (error > maxAbsError) maxAbsError = error;
    if (error > tolerance * (1 + Math.abs(want))) ok = false;
  }
  return { maxAbsError, ok };
};

const ERF_SERIES_LIMIT = 3;
const ERF_SERIES_TERMS = 80;
const ERF_ASYMPTOTIC_TERMS = 8;
const ERF_SATURATED = 6;

/**
 * Reference erf in Float64: the Maclaurin series below 3 (good to about 1e-14)
 * and the asymptotic erfc expansion above it (good to about 2e-9 at 3, better
 * beyond), both far inside what the GPU polynomial is checked against.
 */
export const erf = (x: number): number => {
  const a = Math.abs(x);
  if (a >= ERF_SATURATED) return Math.sign(x);
  if (a < ERF_SERIES_LIMIT) {
    let term = a;
    let sum = a;
    for (let n = 1; n < ERF_SERIES_TERMS; n++) {
      term *= (-a * a) / n;
      sum += term / (2 * n + 1);
    }
    return (Math.sign(x) * 2 * sum) / Math.sqrt(Math.PI);
  }
  let term = 1;
  let sum = 1;
  for (let n = 1; n <= ERF_ASYMPTOTIC_TERMS; n++) {
    term *= -(2 * n - 1) / (2 * a * a);
    sum += term;
  }
  const erfc = (Math.exp(-a * a) / (a * Math.sqrt(Math.PI))) * sum;
  return Math.sign(x) * (1 - erfc);
};

export const gelu = (x: number): number => 0.5 * x * (1 + erf(x / Math.SQRT2));

/** Abramowitz and Stegun 7.1.26, the polynomial the shaders use, evaluated in f32 steps. */
export const geluPolynomialF32 = (x: number): number => {
  const f = Math.fround;
  const z = f(Math.abs(x) * f(Math.SQRT1_2));
  const t = f(1 / f(1 + f(0.3275911 * z)));
  const poly = f(
    t *
      f(
        0.254829592 +
          f(
            t *
              f(
                -0.284496736 +
                  f(
                    t *
                      f(
                        1.421413741 +
                          f(t * f(-1.453152027 + f(t * 1.061405429))),
                      ),
                  ),
              ),
          ),
      ),
  );
  const e = f(1 - f(poly * f(Math.exp(-z * z))));
  return f(0.5 * x * f(1 + Math.sign(x) * e));
};

const GELU_ERROR_GRID = 4_001;
const GELU_ERROR_RANGE = 6;

/** Largest gap between the shader's GELU and the exact one over [-6, 6], reported with the fused kernels. */
export const geluPolynomialMaxError = (): number => {
  let worst = 0;
  for (let i = 0; i < GELU_ERROR_GRID; i++) {
    const x = Math.fround(
      -GELU_ERROR_RANGE + (2 * GELU_ERROR_RANGE * i) / (GELU_ERROR_GRID - 1),
    );
    worst = Math.max(worst, Math.abs(geluPolynomialF32(x) - gelu(x)));
  }
  return worst;
};

/** WGSL reads `-10000` as an integer, so whole numbers get an explicit fraction. */
export const wgslFloat = (value: number): string =>
  Number.isInteger(value) ? value.toFixed(1) : String(value);
