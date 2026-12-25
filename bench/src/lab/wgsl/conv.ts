export type ConvDims = { map: number; channels: number };

const constants = ({ map, channels }: ConvDims): string => `
const HW = ${map};
const C = ${channels};
const C4 = ${channels / 4};`;

/** 3x3, stride 1, padding 1, NHWC. One invocation per output element, scalar loads. */
export const directConv = (dims: ConvDims): string => `
${constants(dims)}
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let co = i32(gid.x);
  let px = i32(gid.y);
  let py = i32(gid.z);
  if (co >= C || px >= HW || py >= HW) { return; }
  var acc: at = 0.0;
  for (var ky = 0; ky < 3; ky++) {
    let iy = py + ky - 1;
    if (iy < 0 || iy >= HW) { continue; }
    for (var kx = 0; kx < 3; kx++) {
      let ix = px + kx - 1;
      if (ix < 0 || ix >= HW) { continue; }
      let x_base = (iy * HW + ix) * C;
      let w_base = ((co * 3 + ky) * 3 + kx) * C;
      for (var ci = 0; ci < C; ci++) {
        acc += at(x[x_base + ci]) * at(w[w_base + ci]);
      }
    }
  }
  y[(py * HW + px) * C + co] = st(acc + at(b[co]));
}`;

/**
 * The same convolution with one invocation per vec4 of output channels and
 * the weights packed so each tap's inner loop reads them in order.
 */
export const packedConv = (dims: ConvDims): string => `
${constants(dims)}
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let co4 = i32(gid.x);
  let px = i32(gid.y);
  let py = i32(gid.z);
  if (co4 >= C4 || px >= HW || py >= HW) { return; }
  var acc = vec4<at>(0.0);
  for (var ky = 0; ky < 3; ky++) {
    let iy = py + ky - 1;
    if (iy < 0 || iy >= HW) { continue; }
    for (var kx = 0; kx < 3; kx++) {
      let ix = px + kx - 1;
      if (ix < 0 || ix >= HW) { continue; }
      let x_base = (iy * HW + ix) * C4;
      let w_base = ((co4 * 3 + ky) * 3 + kx) * C;
      for (var ci4 = 0; ci4 < C4; ci4++) {
        let xv = vec4<at>(x[x_base + ci4]);
        let wi = w_base + ci4 * 4;
        acc += xv.x * vec4<at>(w[wi]) + xv.y * vec4<at>(w[wi + 1]) + xv.z * vec4<at>(w[wi + 2]) + xv.w * vec4<at>(w[wi + 3]);
      }
    }
  }
  y[(py * HW + px) * C4 + co4] = vec4<st>(acc + vec4<at>(b[co4]));
}`;
