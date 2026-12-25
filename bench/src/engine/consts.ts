/**
 * Every name the `kernels` option understands, with its values; the first is
 * the default. The `fuse.*` switches only apply under `fusion: "all"`.
 */
export const KERNEL_OPTIONS: Record<string, readonly string[]> = {
  /** Outputs by rows per invocation: 4x1 (default), 4x4, or 1x1 with a vec4 or scalar dot. */
  linear: ["tile4", "tile4x4", "vec4", "naive"],
  matmul: ["tile4", "vec4", "naive"],
  conv: ["tile4", "vec4", "naive"],
  attention: ["vec4", "naive"],
  /** Where dot products are summed: f32 always, or in the storage type under f16. */
  accum: ["f32", "storage"],
  /** vec4-typed bindings for operands whose layout allows them. */
  packed: ["on", "off"],
  workgroupSize: ["64", "1", "4", "8", "16", "32", "128", "256"],
  /** One compute pass for the whole run, or one per dispatch. */
  passes: ["single", "perDispatch"],
  /** Only storage buffers are implemented; the name is reserved for a texture path. */
  outputStorage: ["buffer"],
  /** Share intermediate buffers between dispatches whose lifetimes do not overlap. */
  bufferReuse: ["on", "off"],
  "fuse.views": ["on", "off"],
  "fuse.elementwise": ["on", "off"],
  "fuse.matmulScale": ["on", "off"],
  "fuse.attention": ["on", "off"],
  "fuse.attentionScores": ["on", "off"],
  "fuse.linearMerge": ["on", "off"],
  "fuse.normFold": ["on", "off"],
  "fuse.post": ["on", "off"],
  "fuse.statsInline": ["off", "on"],
};

/** Buffer sizes are rounded up to this, so a vec4 binding never ends mid-element. */
export const BUFFER_ALIGNMENT = 16;

/** Storage buffers one kernel may bind; the WebGPU default is 8. */
export const WANTED_STORAGE_BUFFERS = 10;
