import { fireEvent, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gridStep, useGridKeys } from "@/utils/useGridKeys";

describe("gridStep", () => {
  // Ten tiles, four to a row: rows of 4, 4 and 2.
  const step = (key: string, index: number) => gridStep(key, index, 10, 4);

  it("moves one tile across and one row up or down", () => {
    expect(step("ArrowRight", 1)).toBe(2);
    expect(step("ArrowLeft", 1)).toBe(0);
    expect(step("ArrowDown", 1)).toBe(5);
    expect(step("ArrowUp", 5)).toBe(1);
  });

  it("runs on through the end of a row in reading order", () => {
    expect(step("ArrowRight", 3)).toBe(4);
    expect(step("ArrowLeft", 4)).toBe(3);
  });

  it("stops at the first and last tile and the top and bottom rows", () => {
    expect(step("ArrowLeft", 0)).toBeUndefined();
    expect(step("ArrowRight", 9)).toBeUndefined();
    expect(step("ArrowUp", 2)).toBeUndefined();
    expect(step("ArrowDown", 8)).toBeUndefined();
  });

  it("lands on the last tile going down onto a short last row", () => {
    expect(step("ArrowDown", 7)).toBe(9);
  });

  it("ignores other keys and an empty grid", () => {
    expect(step("Enter", 1)).toBeUndefined();
    expect(gridStep("ArrowRight", 0, 0, 4)).toBeUndefined();
  });
});

describe("useGridKeys", () => {
  /** A grid of `count` tiles laid out `columns` to a row. */
  const gridOf = (count: number, columns: number) => {
    const grid = document.body.appendChild(document.createElement("div"));
    for (let at = 0; at < count; at += 1) {
      const tile = grid.appendChild(document.createElement("button"));
      Object.defineProperty(tile, "offsetTop", {
        value: Math.floor(at / columns) * 100,
      });
    }
    return grid;
  };

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("reads the row length off the laid-out tiles", () => {
    const onSelect = vi.fn();
    const grid = { current: gridOf(9, 3) };
    renderHook(() =>
      useGridKeys({ grid, index: 1, count: 9, onSelect, enabled: true }),
    );
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(onSelect).toHaveBeenCalledWith(4);
  });

  it("leaves the keys alone while something is open over the grid", () => {
    const onSelect = vi.fn();
    const grid = { current: gridOf(9, 3) };
    renderHook(() =>
      useGridKeys({ grid, index: 1, count: 9, onSelect, enabled: false }),
    );
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("does not count a trailing element that is not a tile", () => {
    const onSelect = vi.fn();
    const grid = { current: gridOf(4, 3) };
    renderHook(() =>
      useGridKeys({ grid, index: 2, count: 3, onSelect, enabled: true }),
    );
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(onSelect).not.toHaveBeenCalled();
  });
});
