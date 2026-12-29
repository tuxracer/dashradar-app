import { fireEvent, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useArrowKeys } from "@/utils/useArrowKeys";

describe("useArrowKeys", () => {
  it("turns on for the right arrow and back for the left", () => {
    const onTurn = vi.fn();
    renderHook(() => useArrowKeys(onTurn));
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(onTurn.mock.calls).toEqual([[1], [-1]]);
  });

  it("leaves other keys, shortcuts, and keys typed into a field alone", () => {
    const onTurn = vi.fn();
    renderHook(() => useArrowKeys(onTurn));
    const field = document.body.appendChild(document.createElement("input"));
    fireEvent.keyDown(window, { key: "ArrowUp" });
    fireEvent.keyDown(window, { key: "ArrowLeft", metaKey: true });
    fireEvent.keyDown(field, { key: "ArrowRight" });
    field.remove();
    expect(onTurn).not.toHaveBeenCalled();
  });

  it("stops listening once unmounted", () => {
    const onTurn = vi.fn();
    renderHook(() => useArrowKeys(onTurn)).unmount();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(onTurn).not.toHaveBeenCalled();
  });
});
