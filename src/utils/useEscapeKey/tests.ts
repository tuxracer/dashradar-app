import { fireEvent, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useEscapeKey } from "@/utils/useEscapeKey";

describe("useEscapeKey", () => {
  it("closes the screen on top without the one under it hearing the key", () => {
    const under = vi.fn();
    window.addEventListener("keydown", under);
    const onEscape = vi.fn();
    const { unmount } = renderHook(() => useEscapeKey(onEscape));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(under).not.toHaveBeenCalled();
    // Gone with the screen, so the next press reaches what was under it.
    unmount();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(under).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", under);
  });

  it("lets every other key through", () => {
    const under = vi.fn();
    window.addEventListener("keydown", under);
    const onEscape = vi.fn();
    renderHook(() => useEscapeKey(onEscape));
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onEscape).not.toHaveBeenCalled();
    expect(under).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", under);
  });

  it("leaves the key to whatever is under it while switched off", () => {
    const under = vi.fn();
    window.addEventListener("keydown", under);
    const onEscape = vi.fn();
    renderHook(() => useEscapeKey(onEscape, false));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onEscape).not.toHaveBeenCalled();
    expect(under).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", under);
  });
});
