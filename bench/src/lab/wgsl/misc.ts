/** The cheapest dispatch that still has an observable effect: one invocation, one increment. */
export const COUNTER_WGSL = `
@compute @workgroup_size(1)
fn main() {
  counter[0] = counter[0] + 1u;
}`;

/** A straight vec4 copy, the ceiling any kernel that touches this much memory can reach. */
export const copyPass = (rows: number, cols4: number): string => `
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= ${cols4}u || gid.y >= ${rows}u) { return; }
  let index = gid.y * ${cols4}u + gid.x;
  y[index] = x[index];
}`;
