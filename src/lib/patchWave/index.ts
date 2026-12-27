import {
  PATCH_WAVE_GRID,
  PATCH_WAVE_PEAK_ALPHA,
  PATCH_WAVE_RGB,
  PATCH_WAVE_TRAVEL,
  PATCH_WAVE_VEIL,
} from "./consts";

export * from "./consts";

/**
 * How far one tile is through its flash at a point in the wave's run, both
 * 0 to 1. The wave crosses from the top-left corner to the bottom-right, so
 * tiles on one diagonal flash together. 0 is a tile not reached yet and 1 is
 * one the wave has left.
 */
export const patchWaveTile = (
  progress: number,
  row: number,
  column: number,
): number => {
  const reachedAt =
    ((row + column) / (2 * (PATCH_WAVE_GRID - 1))) * PATCH_WAVE_TRAVEL;
  const flash = (progress - reachedAt) / (1 - PATCH_WAVE_TRAVEL);
  return Math.min(1, Math.max(0, flash));
};

/** Draws the wave at one point in its run over a square canvas of `size`. */
export const drawPatchWave = (
  context: CanvasRenderingContext2D,
  size: number,
  progress: number,
) => {
  const tile = size / PATCH_WAVE_GRID;
  context.clearRect(0, 0, size, size);
  for (let row = 0; row < PATCH_WAVE_GRID; row += 1) {
    for (let column = 0; column < PATCH_WAVE_GRID; column += 1) {
      const flash = patchWaveTile(progress, row, column);
      if (flash >= 1) {
        continue;
      }
      const x = column * tile;
      const y = row * tile;
      if (flash <= 0) {
        context.fillStyle = PATCH_WAVE_VEIL;
        context.fillRect(x, y, tile, tile);
        continue;
      }
      const fade = 1 - flash;
      context.fillStyle = `rgba(${PATCH_WAVE_RGB}, ${PATCH_WAVE_PEAK_ALPHA * fade})`;
      context.fillRect(x, y, tile, tile);
      context.strokeStyle = `rgba(${PATCH_WAVE_RGB}, ${fade})`;
      context.strokeRect(x + 0.5, y + 0.5, tile - 1, tile - 1);
    }
  }
};
