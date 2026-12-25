import type { Precision } from "./types";

/** Backbone token count of the shipping graph: 4 windows of 256 patches plus a class token each. */
export const WINDOW_PATCHES = 256;
export const WINDOW_COUNT = 4;
export const BACKBONE_WIDTH = 384;
export const MLP_RATIO = 4;
export const HEAD_COUNT = 6;
export const HEAD_DIM = 64;
export const BLOCK_COUNT = 12;
/** Blocks 3, 6 and 9 of the shipping graph attend globally; the rest stay inside a window. */
export const DEFAULT_GLOBAL_BLOCKS = 3;
export const CONV_CHANNELS = 128;
export const CONV_MAP = 32;
export const PROJECTOR_IN = 1_536;
export const PROJECTOR_IN_SMALL = 640;
export const PROJECTOR_OUT = 256;

export const LAYER_NORM_EPSILON = 1e-5;

/** Counts for the fixed-cost probes: passes, submits or dispatches per measurement. */
export const FIXED_COST_COUNTS = [1, 50, 200];
/** Sequential submit-and-wait rounds averaged by the completion-signal probes. */
export const COMPLETION_SIGNAL_ROUNDS = 20;

/** Wall time one timed batch aims for, which sets how many runs it encodes. */
export const BATCH_TARGET_MS = 150;
export const BATCH_TARGET_QUICK_MS = 60;
export const MAX_REPS = 64;
export const MAX_REPS_QUICK = 32;
export const TIMED_BATCHES = 3;
/** A single run slower than this is timed twice, not three times, to keep the whole lab short. */
export const SLOW_RUN_MS = 500;
/** A variant silent for this long is recorded as hung and the device is replaced. */
export const VARIANT_TIMEOUT_MS = 60_000;

/** Outputs checked per variant, spread over the whole output plus both ends. */
export const VERIFY_SAMPLES = 2_048;
export const VERIFY_EDGE_SAMPLES = 64;
/** Attention rows (head, query token) checked per variant. */
export const VERIFY_ATTENTION_ROWS = 32;
/** Tokens followed through one whole block by the chain check. */
export const VERIFY_CHAIN_TOKENS = 6;

/**
 * A variant passes while every checked output is within `tolerance * (1 +
 * |reference|)`. f32 is the 1e-3 the brief asks for. f16 storage rounds every
 * stored value to 11 bits, a relative 5e-4 per buffer a value passes through,
 * so it gets 5e-3. f16 arithmetic also rounds each partial sum of up to 1,536
 * products, which a random-walk estimate puts near 3e-2, so it gets 1e-1. A
 * miscompiled shader is wrong by the size of the output, far outside all three.
 */
export const TOLERANCE: Record<Precision, number> = {
  f32: 1e-3,
  "f16-store": 5e-3,
  f16: 1e-1,
};
/** The chain stores seven intermediates per block, so its rounding compounds. */
export const CHAIN_TOLERANCE_FACTOR = 5;

/** Score written for padded attention columns; its exponential is zero in f16 and f32. */
export const MASKED_SCORE = -1e4;

export const SEED = 0x5eed_1234;
