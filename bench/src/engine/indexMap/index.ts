import type { IndexMap, Level, Strided } from "./types";

export * from "./types";

export const sizeOf = (dims: readonly number[]): number =>
  dims.reduce((product, dim) => product * dim, 1);

/** Row-major weight of each axis: the flat-index step of one unit along it. */
export const weightsOf = (dims: readonly number[]): number[] => {
  const weights = new Array<number>(dims.length);
  let weight = 1;
  for (let axis = dims.length - 1; axis >= 0; axis -= 1) {
    weights[axis] = weight;
    weight *= dims[axis];
  }
  return weights;
};

const applyLevel = (level: Level, index: number): number => {
  let rest = index;
  let out = level.offset;
  for (let axis = level.dims.length - 1; axis >= 0; axis -= 1) {
    const dim = level.dims[axis];
    out += (rest % dim) * level.strides[axis];
    rest = Math.floor(rest / dim);
  }
  return out;
};

export const applyMap = (map: IndexMap, index: number): number =>
  map.reduce((current, level) => applyLevel(level, current), index);

const isIdentityLevel = (level: Level): boolean => {
  if (level.offset !== 0) {
    return false;
  }
  const weights = weightsOf(level.dims);
  return level.dims.every(
    (dim, axis) => dim === 1 || level.strides[axis] === weights[axis],
  );
};

/**
 * Re-express a level over a different digit shape with the same element count,
 * or return null when the level is not affine in those digits. A new digit is
 * fine when it is a piece of one old digit, or when it spans old digits whose
 * strides are in step with their weights.
 */
export const recastLevel = (
  level: Level,
  dims: readonly number[],
): Level | null => {
  if (sizeOf(dims) !== sizeOf(level.dims)) {
    return null;
  }
  const oldWeights = weightsOf(level.dims);
  const newWeights = weightsOf(dims);
  const strides = new Array<number>(dims.length).fill(0);
  for (let axis = 0; axis < dims.length; axis += 1) {
    if (dims[axis] === 1) {
      continue;
    }
    const low = newWeights[axis];
    const high = low * dims[axis];
    const overlapping: number[] = [];
    level.dims.forEach((dim, old) => {
      const oldLow = oldWeights[old];
      if (dim > 1 && oldLow < high && low < oldLow * dim) {
        overlapping.push(old);
      }
    });
    if (overlapping.length === 0) {
      return null;
    }
    const first = overlapping[0];
    const firstLow = oldWeights[first];
    const firstHigh = firstLow * level.dims[first];
    if (overlapping.length === 1 && firstLow <= low && high <= firstHigh) {
      if (low % firstLow !== 0) {
        return null;
      }
      strides[axis] = level.strides[first] * (low / firstLow);
      continue;
    }
    // The new digit covers several old ones: they must tile it exactly and
    // advance the output by one common step per unit of the new digit.
    const lowest = overlapping[overlapping.length - 1];
    if (oldWeights[lowest] !== low || firstHigh !== high) {
      return null;
    }
    const step = level.strides[lowest];
    for (const old of overlapping) {
      if (level.strides[old] !== step * (oldWeights[old] / low)) {
        return null;
      }
    }
    strides[axis] = step;
  }
  return { dims: [...dims], strides, offset: level.offset };
};

/**
 * Merge `outer` (whose output indexes a tensor of shape `mid`) into `inner`
 * (which reads that tensor), or null when the pair is not one strided level.
 */
const mergeLevels = (
  outer: Level,
  mid: readonly number[],
  inner: Level,
): Level | null => {
  const recast = recastLevel(inner, mid);
  if (recast === null) {
    return null;
  }
  const midWeights = weightsOf(mid);
  // Where the outer offset and each outer digit land, per axis of `mid`.
  const reach = new Array<number>(mid.length).fill(0);
  let offset = recast.offset;
  let rest = outer.offset;
  for (let axis = 0; axis < mid.length; axis += 1) {
    const digit = Math.floor(rest / midWeights[axis]);
    rest -= digit * midWeights[axis];
    reach[axis] = digit;
    offset += digit * recast.strides[axis];
  }
  const strides = new Array<number>(outer.dims.length).fill(0);
  for (let digit = 0; digit < outer.dims.length; digit += 1) {
    const stride = outer.strides[digit];
    const span = outer.dims[digit] - 1;
    if (span === 0 || stride === 0) {
      continue;
    }
    let found = -1;
    for (let axis = 0; axis < mid.length; axis += 1) {
      const weight = midWeights[axis];
      if (
        mid[axis] > 1 &&
        stride % weight === 0 &&
        reach[axis] + (stride / weight) * span < mid[axis]
      ) {
        found = axis;
        break;
      }
    }
    if (found < 0) {
      return null;
    }
    const step = stride / midWeights[found];
    reach[found] += step * span;
    strides[digit] = step * recast.strides[found];
  }
  return { dims: [...outer.dims], strides, offset };
};

/**
 * `outer` followed by `inner`, where `mid` is the shape of the tensor between
 * them. Adjacent levels are merged when the pair is still strided, which is
 * what keeps a transpose of a reshape of a slice down to one level.
 */
export const composeMaps = (
  outer: IndexMap,
  mid: readonly number[],
  inner: IndexMap,
): IndexMap => {
  const head = outer.filter((level) => !isIdentityLevel(level));
  const tail = inner.filter((level) => !isIdentityLevel(level));
  if (head.length === 0 || tail.length === 0) {
    return [...head, ...tail];
  }
  const merged = mergeLevels(head[head.length - 1], mid, tail[0]);
  if (merged === null) {
    return [...head, ...tail];
  }
  const rest = isIdentityLevel(merged) ? [] : [merged];
  return [...head.slice(0, -1), ...rest, ...tail.slice(1)];
};

/** The map of `Transpose(perm)` applied to a tensor of shape `shape`. */
export const transposeMap = (
  shape: readonly number[],
  perm: readonly number[],
): IndexMap => {
  const weights = weightsOf(shape);
  return [
    {
      dims: perm.map((axis) => shape[axis]),
      strides: perm.map((axis) => weights[axis]),
      offset: 0,
    },
  ];
};

/** `length` elements from `start` in steps of `step` along one axis. */
export const sliceMap = (
  shape: readonly number[],
  axis: number,
  start: number,
  step: number,
  length: number,
): IndexMap => {
  const weights = weightsOf(shape);
  return [
    {
      dims: shape.map((dim, at) => (at === axis ? length : dim)),
      strides: weights.map((weight, at) =>
        at === axis ? weight * step : weight,
      ),
      offset: start * weights[axis],
    },
  ];
};

/** Numpy broadcasting of `from` up to `to`, right-aligned. */
export const broadcastMap = (
  from: readonly number[],
  to: readonly number[],
): IndexMap => {
  const weights = weightsOf(from);
  const lead = to.length - from.length;
  const strides = to.map((dim, axis) => {
    const source = axis - lead;
    if (source < 0 || from[source] === 1) {
      return 0;
    }
    if (from[source] !== dim) {
      throw new RangeError(`cannot broadcast [${from}] to [${to}]`);
    }
    return weights[source];
  });
  return [{ dims: [...to], strides, offset: 0 }];
};

/** The map as one affine function of coordinates in `shape`, if it is one. */
export const stridedOver = (
  map: IndexMap,
  shape: readonly number[],
): Strided | null => {
  const levels = map.filter((level) => !isIdentityLevel(level));
  if (levels.length === 0) {
    return { offset: 0, strides: weightsOf(shape) };
  }
  if (levels.length > 1) {
    return null;
  }
  const recast = recastLevel(levels[0], shape);
  return recast && { offset: recast.offset, strides: recast.strides };
};

/**
 * The inverse of a map made only of transposes and reshapes, or null when the
 * map drops, repeats or offsets elements.
 */
export const invertMap = (map: IndexMap): IndexMap | null => {
  const inverse: Level[] = [];
  for (const level of map) {
    if (level.offset !== 0) {
      return null;
    }
    const weights = weightsOf(level.dims);
    const digits = level.dims
      .map((dim, axis) => ({
        dim,
        stride: level.strides[axis],
        weight: weights[axis],
      }))
      .filter((digit) => digit.dim > 1)
      .sort((a, b) => b.stride - a.stride);
    const expected = weightsOf(digits.map((digit) => digit.dim));
    if (digits.some((digit, at) => digit.stride !== expected[at])) {
      return null;
    }
    inverse.unshift({
      dims: digits.map((digit) => digit.dim),
      strides: digits.map((digit) => digit.weight),
      offset: 0,
    });
  }
  return inverse.filter((level) => !isIdentityLevel(level));
};

/** A key equal for maps that are written the same way after dropping no-ops. */
export const mapKey = (map: IndexMap): string =>
  JSON.stringify(
    map
      .filter((level) => !isIdentityLevel(level))
      .map((level) => {
        const digits = level.dims
          .map((dim, axis) => [dim, level.strides[axis]])
          .filter(([dim]) => dim > 1);
        return [level.offset, digits];
      }),
  );

/**
 * WGSL for the map applied to the u32 expression `index`. Each level becomes
 * one sum of constant divisions, so the shader compiler sees only literals.
 */
export const mapToWgsl = (map: IndexMap, index: string): string =>
  map
    .filter((level) => !isIdentityLevel(level))
    .reduce((current, level) => {
      const weights = weightsOf(level.dims);
      const terms: string[] = level.offset === 0 ? [] : [`${level.offset}u`];
      level.dims.forEach((dim, axis) => {
        const stride = level.strides[axis];
        if (dim === 1 || stride === 0) {
          return;
        }
        const divided =
          weights[axis] === 1
            ? `(${current})`
            : `((${current}) / ${weights[axis]}u)`;
        const digit =
          axis === firstRealAxis(level) ? divided : `(${divided} % ${dim}u)`;
        terms.push(stride === 1 ? digit : `${digit} * ${stride}u`);
      });
      return terms.length === 0 ? "0u" : `(${terms.join(" + ")})`;
    }, index);

/** The outermost digit needs no modulo: the index never exceeds the tensor. */
const firstRealAxis = (level: Level): number =>
  level.dims.findIndex((dim) => dim > 1);
