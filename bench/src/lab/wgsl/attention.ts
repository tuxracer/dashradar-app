import { MASKED_SCORE } from "../consts";
import { wgslFloat } from "../numeric";

export type AttentionDims = {
  /** Tokens per window; the global case is one window holding every token. */
  window: number;
  windows: number;
  heads: number;
  headDim: number;
};

/** Score rows are padded to whole vec4s; a 257-token window has 260 columns. */
export const paddedWindow = (window: number): number =>
  Math.ceil(window / 4) * 4;

/** The PV kernel splits a head's output into this many invocations. */
export const VALUE_PARTS = 4;

const constants = (dims: AttentionDims): string => {
  const width = dims.heads * dims.headDim;
  return `
const WIN = ${dims.window}u;
const WINP = ${paddedWindow(dims.window)}u;
const WINP4 = ${paddedWindow(dims.window) / 4}u;
const NW = ${dims.windows}u;
const H = ${dims.heads}u;
const D4 = ${dims.headDim / 4}u;
const C4 = ${width / 4}u;
const SCALE = ${wgslFloat(1 / Math.sqrt(dims.headDim))};
const MASKED = ${wgslFloat(MASKED_SCORE)};`;
};

/**
 * Four scores of one query against keys j0 to j0+3, with `q_base`, `key_token`
 * (first token of the window), `head_offset` and `j0` in scope. Reads past the
 * window are clamped to its last key and then overwritten with MASKED.
 */
const FOUR_SCORES = `
  var dots = vec4<at>(0.0);
  let limit = WIN - 1u;
  let k0 = (key_token + min(j0, limit)) * C4 + head_offset;
  let k1 = (key_token + min(j0 + 1u, limit)) * C4 + head_offset;
  let k2 = (key_token + min(j0 + 2u, limit)) * C4 + head_offset;
  let k3 = (key_token + min(j0 + 3u, limit)) * C4 + head_offset;
  for (var d = 0u; d < D4; d++) {
    let qv = vec4<at>(q[q_base + d]);
    dots += vec4<at>(
      dot(qv, vec4<at>(k[k0 + d])),
      dot(qv, vec4<at>(k[k1 + d])),
      dot(qv, vec4<at>(k[k2 + d])),
      dot(qv, vec4<at>(k[k3 + d])),
    );
  }
  let scores = select(
    vec4<f32>(dots) * SCALE,
    vec4<f32>(MASKED),
    vec4<u32>(j0, j0 + 1u, j0 + 2u, j0 + 3u) >= vec4<u32>(WIN),
  );`;

/** Pass 1 of 3: one invocation per (window and head, query, four keys) writes raw scores. */
export const scoresPass = (dims: AttentionDims): string => `
${constants(dims)}
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let j0 = gid.x * 4u;
  let i = gid.y;
  if (gid.x >= WINP4 || i >= WIN) { return; }
  let key_token = (gid.z / H) * WIN;
  let head_offset = (gid.z % H) * D4;
  let q_base = (key_token + i) * C4 + head_offset;
${FOUR_SCORES}
  s[(gid.z * WIN + i) * WINP4 + gid.x] = vec4<st>(scores);
}`;

/** Pass 2 of 3: one invocation per score row. The exponentials are f32 at every precision. */
export const softmaxPass = (dims: AttentionDims): string => `
${constants(dims)}
@compute @workgroup_size(16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= NW * H * WIN) { return; }
  let base = gid.x * WINP4;
  var peak4 = vec4<f32>(MASKED);
  for (var j = 0u; j < WINP4; j++) {
    peak4 = max(peak4, vec4<f32>(s[base + j]));
  }
  let peak = max(max(peak4.x, peak4.y), max(peak4.z, peak4.w));
  var sum4 = vec4<f32>(0.0);
  for (var j = 0u; j < WINP4; j++) {
    sum4 += exp(vec4<f32>(s[base + j]) - peak);
  }
  let inv = 1.0 / (sum4.x + sum4.y + sum4.z + sum4.w);
  for (var j = 0u; j < WINP4; j++) {
    p[base + j] = vec4<st>(exp(vec4<f32>(s[base + j]) - peak) * inv);
  }
}`;

/**
 * Passes 1 and 2 in one: an invocation owns a whole probability row, writing
 * raw scores into it, then exponentials, then the normalized values. No score
 * buffer exists, and the row is only ever touched by its own invocation.
 */
export const scoresSoftmaxPass = (
  dims: AttentionDims,
  workgroup: number,
): string => `
${constants(dims)}
@compute @workgroup_size(${workgroup}, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= WIN) { return; }
  let key_token = (gid.y / H) * WIN;
  let head_offset = (gid.y % H) * D4;
  let q_base = (key_token + i) * C4 + head_offset;
  let base = (gid.y * WIN + i) * WINP4;
  var peak4 = vec4<f32>(MASKED);
  for (var j4 = 0u; j4 < WINP4; j4++) {
    let j0 = j4 * 4u;
${FOUR_SCORES}
    p[base + j4] = vec4<st>(scores);
    peak4 = max(peak4, scores);
  }
  let peak = max(max(peak4.x, peak4.y), max(peak4.z, peak4.w));
  var sum4 = vec4<f32>(0.0);
  for (var j4 = 0u; j4 < WINP4; j4++) {
    let e = exp(vec4<f32>(p[base + j4]) - peak);
    sum4 += e;
    p[base + j4] = vec4<st>(e);
  }
  let inv = 1.0 / (sum4.x + sum4.y + sum4.z + sum4.w);
  for (var j4 = 0u; j4 < WINP4; j4++) {
    p[base + j4] = vec4<st>(vec4<f32>(p[base + j4]) * inv);
  }
}`;

const range = (count: number): number[] =>
  Array.from({ length: count }, (_, index) => index);

/**
 * Probabilities times values. One invocation produces a quarter of one head's
 * output for one token, so each loaded probability feeds `headDim / 4`
 * multiply-accumulates. `p` is bound as scalars here to walk a row without
 * touching its padding.
 */
export const valuesPass = (dims: AttentionDims): string => {
  const vectors = dims.headDim / 4 / VALUE_PARTS;
  return `
${constants(dims)}
const PARTS = ${VALUE_PARTS}u;
const VPP = ${vectors}u;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let token = gid.y;
  if (gid.x >= H * PARTS || token >= NW * WIN) { return; }
  let head = gid.x / PARTS;
  let window = token / WIN;
  let lane = head * D4 + (gid.x % PARTS) * VPP;
  let row = ((window * H + head) * WIN + token % WIN) * WINP;
  let value_base = window * WIN * C4 + lane;
${range(vectors)
  .map((a) => `  var acc_${a} = vec4<at>(0.0);`)
  .join("\n")}
  for (var j = 0u; j < WIN; j++) {
    let weight = at(p[row + j]);
    let v_base = value_base + j * C4;
${range(vectors)
  .map((a) => `    acc_${a} += weight * vec4<at>(v[v_base + ${a}u]);`)
  .join("\n")}
  }
${range(vectors)
  .map((a) => `  y[token * C4 + lane + ${a}u] = vec4<st>(acc_${a});`)
  .join("\n")}
}`;
};

/**
 * All three passes in one: an invocation owns (head, query token), walks the
 * keys once for the largest score, then again to accumulate exp(score - peak)
 * times the value row. Scores are computed twice, but no probability matrix is
 * ever written, which for global attention is 25 MB of traffic avoided.
 */
export const fusedAttentionPass = (
  dims: AttentionDims,
  workgroup: number,
): string => `
${constants(dims)}
fn score(q_base: u32, k_base: u32) -> f32 {
  var acc = vec4<at>(0.0);
  for (var d = 0u; d < D4; d++) {
    acc += vec4<at>(q[q_base + d]) * vec4<at>(k[k_base + d]);
  }
  return f32(acc.x + acc.y + acc.z + acc.w) * SCALE;
}
@compute @workgroup_size(${workgroup}, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= WIN) { return; }
  let key_token = (gid.y / H) * WIN;
  let head_offset = (gid.y % H) * D4;
  let q_base = (key_token + i) * C4 + head_offset;
  var peak = MASKED;
  for (var j = 0u; j < WIN; j++) {
    peak = max(peak, score(q_base, (key_token + j) * C4 + head_offset));
  }
  var acc: array<vec4<at>, ${dims.headDim / 4}>;
  var sum = 0.0;
  for (var j = 0u; j < WIN; j++) {
    let base = (key_token + j) * C4 + head_offset;
    let e = exp(score(q_base, base) - peak);
    sum += e;
    for (var d = 0u; d < D4; d++) {
      acc[d] += at(e) * vec4<at>(v[base + d]);
    }
  }
  let inv = at(1.0 / sum);
  for (var d = 0u; d < D4; d++) {
    y[q_base + d] = vec4<st>(acc[d] * inv);
  }
}`;
