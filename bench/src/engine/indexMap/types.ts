/**
 * One strided step of an index map: the incoming flat index is split into
 * mixed-radix digits over `dims`, and the outgoing index is `offset` plus each
 * digit times its stride. A stride of 0 is a broadcast.
 */
export type Level = {
  readonly dims: readonly number[];
  readonly strides: readonly number[];
  readonly offset: number;
};

/** Levels applied first to last. The empty map is the identity. */
export type IndexMap = readonly Level[];

/** A map that is one affine function of the coordinates of a known shape. */
export type Strided = {
  readonly offset: number;
  readonly strides: readonly number[];
};
