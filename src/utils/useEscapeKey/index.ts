import { useEffect, useRef } from "react";

/**
 * Calls `onEscape` for the Escape key while mounted and `enabled`, for the
 * screen on top to close itself. Heard on the capture phase and consumed,
 * because the settings panel listens for the same key and would otherwise
 * close the screen underneath as well.
 */
export const useEscapeKey = (onEscape: () => void, enabled = true) => {
  // Read through a ref so the window stays subscribed across renders.
  const latest = useRef(onEscape);
  useEffect(() => {
    latest.current = onEscape;
  });
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.stopImmediatePropagation();
      latest.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
    };
  }, [enabled]);
};
