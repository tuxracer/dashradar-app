import { useEffect, useRef } from "react";
import type { RefObject } from "react";

const STEPS: Record<string, { across: number; down: number }> = {
  ArrowLeft: { across: -1, down: 0 },
  ArrowRight: { across: 1, down: 0 },
  ArrowUp: { across: 0, down: -1 },
  ArrowDown: { across: 0, down: 1 },
};

/**
 * Where an arrow key moves the selection on a grid read left to right and top
 * to bottom, or undefined when the key is not an arrow or there is no tile
 * that way. Left and right run on through the ends of a row, the way reading
 * order does; down from above a short last row lands on its last tile.
 */
export const gridStep = (
  key: string,
  index: number,
  count: number,
  columns: number,
): number | undefined => {
  const step = STEPS[key];
  if (!step || count === 0 || columns < 1) {
    return undefined;
  }
  const lastRow = Math.floor((count - 1) / columns);
  const wanted = index + step.across + step.down * columns;
  const to =
    step.down === 1 && Math.floor(index / columns) < lastRow
      ? Math.min(wanted, count - 1)
      : wanted;
  return to >= 0 && to < count && to !== index ? to : undefined;
};

type GridKeys = {
  /** The grid element, whose leading children are the tiles in order. */
  grid: RefObject<HTMLElement | null>;
  /** Which tile is selected now. */
  index: number;
  /** How many tiles there are. */
  count: number;
  onSelect: (index: number) => void;
  /** Off while something is open over the grid and has the keys. */
  enabled: boolean;
};

/**
 * Moves a grid's selection with the arrow keys and keeps the selected tile in
 * view. The number of columns is read off the laid-out tiles at each press,
 * since the grid fits as many as the window is wide. Keys typed into a field
 * are left to the field.
 */
export const useGridKeys = (keys: GridKeys) => {
  // Read through a ref so the window stays subscribed across renders.
  const latest = useRef(keys);
  useEffect(() => {
    latest.current = keys;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { grid, index, count, onSelect, enabled } = latest.current;
      const typing =
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement;
      if (
        !enabled ||
        typing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return;
      }
      const tiles = Array.from(grid.current?.children ?? [])
        .slice(0, count)
        .filter((tile): tile is HTMLElement => tile instanceof HTMLElement);
      const top = tiles.at(0)?.offsetTop;
      const columns = tiles.filter((tile) => tile.offsetTop === top).length;
      const to = gridStep(event.key, index, tiles.length, columns);
      if (!(event.key in STEPS)) {
        return;
      }
      // Cancelled even with nowhere to go, or the sheet scrolls instead.
      event.preventDefault();
      if (to === undefined) {
        return;
      }
      onSelect(to);
      // Absent in jsdom.
      tiles[to].scrollIntoView?.({ block: "nearest" });
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);
};
