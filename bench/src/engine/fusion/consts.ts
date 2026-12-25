import type { Fusions } from "./types";

export const ALL_FUSIONS: Fusions = {
  views: true,
  elementwise: true,
  matmulScale: true,
  attention: true,
  attentionScores: true,
  linearMerge: true,
  normFold: true,
  post: true,
  // Off until a phone says whole-row invocations are not slower than the pass they save.
  statsInline: false,
};

export const NO_FUSIONS: Fusions = {
  views: false,
  elementwise: false,
  matmulScale: false,
  attention: false,
  attentionScores: false,
  linearMerge: false,
  normFold: false,
  post: false,
  statsInline: false,
};

/**
 * A value read by several consumers stays inlined only while its expression is
 * this small; past it, one dispatch is cheaper than recomputing it per reader.
 */
export const MAX_SHARED_INLINE_COST = 6;

/** Ceiling on the expression inlined into an operand that is read several times per element. */
export const MAX_REPEATED_INLINE_COST = 24;

/** Elementwise nodes considered when looking for the chain to fold into a row kernel. */
export const MAX_POST_REGION = 24;

/**
 * A row kernel that loads at most this many operand elements per run may
 * compute a cheap operand inline instead of reading it from a buffer: on work
 * this small a dispatch costs more than the arithmetic it would save.
 */
export const MAX_LAZY_OPERAND_READS = 16_000_000;

/** Largest expression inlined into a row kernel's loop that way. */
export const MAX_LAZY_OPERAND_COST = 4;

/** Longest softmax axis that is inlined into its reader instead of dispatched. */
export const MAX_INLINE_SOFTMAX = 4;
