import type { DispatchRemap } from "./types";
import { MAX_WORKGROUPS_PER_DIMENSION } from "./consts";

const ENTRY_POINT_MARKER = "@compute";

export const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Split generated WGSL into the declarations ahead of the entry point and the
 * entry point itself. The declarations are kept verbatim by every rewrite,
 * which is what carries the bindings, the uniform struct and the f16 or f32
 * element types across unchanged.
 */
export const splitAtEntryPoint = (
  source: string,
): { declarations: string; entry: string } | undefined => {
  const at = source.indexOf(ENTRY_POINT_MARKER);
  if (at < 0 || source.indexOf(ENTRY_POINT_MARKER, at + 1) >= 0) {
    return undefined;
  }
  return { declarations: source.slice(0, at), entry: source.slice(at) };
};

/** Remove each line exactly once; undefined when one is missing or repeated. */
export const removeLines = (
  text: string,
  lines: readonly string[],
): string | undefined => {
  let result = text;
  for (const line of lines) {
    const at = result.indexOf(line);
    if (at < 0 || result.indexOf(line, at + 1) >= 0) {
      return undefined;
    }
    result = result.slice(0, at) + result.slice(at + line.length);
  }
  return result;
};

/**
 * The runtime dispatches one workgroup per row. The replacement runs one
 * invocation per row, so the same rows fit in 1/rowsPerGroup as many groups.
 * The shader must derive its row as `global_id.y * num_workgroups.x *
 * rowsPerGroup + global_id.x` and bounds-check it, since the last group
 * overshoots.
 */
export const rowsToGroups =
  (rowsPerGroup: number): DispatchRemap =>
  (x, y, z) => {
    const groups = Math.ceil((x * y * z) / rowsPerGroup);
    return groups <= MAX_WORKGROUPS_PER_DIMENSION
      ? [groups, 1, 1]
      : [
          MAX_WORKGROUPS_PER_DIMENSION,
          Math.ceil(groups / MAX_WORKGROUPS_PER_DIMENSION),
          1,
        ];
  };
