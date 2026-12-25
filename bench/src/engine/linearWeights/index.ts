/**
 * Fold a LayerNorm into the linear that reads it. With per-row `mean` and
 * `scale` (one over the standard deviation) left to compute at run time,
 *
 *   W (gamma * (x - mean) * scale + beta) + b
 *     = scale * (W' x) - scale * mean * rowSums + bias
 *
 * where W' = W diag(gamma), rowSums are the row sums of W', and
 * bias = W beta + b. `stored` is what the GPU will read W' back as: the row
 * sums are taken from that, because `W' x` and `mean * rowSums` only cancel if
 * both use the same weights. Sums are in float64.
 */
export const foldNormIntoLinear = (
  weight: Float32Array,
  bias: Float32Array | null,
  gamma: Float32Array,
  beta: Float32Array,
  stored: (weights: Float32Array) => Float32Array = (weights) => weights,
): { weight: Float32Array; bias: Float32Array; rowSums: Float32Array } => {
  const inputs = gamma.length;
  const outputs = weight.length / inputs;
  const folded = stored(weight.map((value, at) => value * gamma[at % inputs]));
  const foldedBias = new Float32Array(outputs);
  const rowSums = new Float32Array(outputs);
  for (let o = 0; o < outputs; o += 1) {
    let sum = 0;
    let shift = bias === null ? 0 : bias[o];
    for (let k = 0; k < inputs; k += 1) {
      sum += folded[o * inputs + k];
      shift += weight[o * inputs + k] * beta[k];
    }
    rowSums[o] = sum;
    foldedBias[o] = shift;
  }
  return { weight: folded, bias: foldedBias, rowSums };
};

/**
 * Reorder a convolution weight from ONNX's [outputs, channels, kH, kW] to
 * [outputs, kH, kW, channels], so a kernel whose inner loop runs over channels
 * reads it contiguously.
 */
export const channelsLastWeight = (
  weight: Float32Array,
  [outputs, channels, kernelH, kernelW]: readonly number[],
): Float32Array => {
  const out = new Float32Array(weight.length);
  const taps = kernelH * kernelW;
  for (let o = 0; o < outputs; o += 1) {
    for (let c = 0; c < channels; c += 1) {
      for (let tap = 0; tap < taps; tap += 1) {
        out[(o * taps + tap) * channels + c] =
          weight[(o * channels + c) * taps + tap];
      }
    }
  }
  return out;
};
