import { useEffect, useRef } from "react";

/**
 * Calls `onTurn` for the left and right arrow keys while the component is
 * mounted, back for left and on for right: the keyboard's swipe, for a viewer
 * that is turned by swiping on a phone. A key held down repeats, as it does
 * anywhere else. Keys typed into a field are left to the field.
 */
export const useArrowKeys = (onTurn: (by: 1 | -1) => void) => {
  // Read through a ref so the window stays subscribed across renders.
  const latest = useRef(onTurn);
  useEffect(() => {
    latest.current = onTurn;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const by =
        event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      const typing =
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement;
      if (
        by === 0 ||
        typing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return;
      }
      event.preventDefault();
      latest.current(by);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);
};
