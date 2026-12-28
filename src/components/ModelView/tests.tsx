import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelView } from "@/components/ModelView";
import type { ModelFrameEvent, ModelFrameListener } from "@/lib/modelFrame";

/** A frame feed the test posts into by hand. */
const feed = () => {
  let listener: ModelFrameListener | undefined;
  return {
    subscribe: (next: ModelFrameListener) => {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    emit: (event: ModelFrameEvent) => act(() => listener?.(event)),
  };
};

const posted = (kind: string): ModelFrameEvent => ({
  type: "posted",
  picture: document.createElement("canvas"),
  view: { kind, center: { x: 5, y: 5 }, side: 10 },
  expectedMs: 0,
});

beforeEach(() => {
  // jsdom has no canvas; the view draws nothing here and that is fine.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ModelView", () => {
  it("laid over another view, shows only while a second look is the scan in hand", () => {
    const { subscribe, emit } = feed();
    render(<ModelView looksOnly detections={[]} subscribe={subscribe} />);
    const view = screen.getByTestId("model-view");
    // Nothing posted yet, then an ordinary scan: the view under it stays.
    expect(view).toHaveAttribute("data-hidden", "true");
    emit(posted("sweep"));
    expect(view).toHaveAttribute("data-hidden", "true");
    emit(posted("look"));
    expect(view).toHaveAttribute("data-hidden", "false");
    // Still up once the look is answered, so its boxes can be read.
    emit({ type: "answered" });
    expect(view).toHaveAttribute("data-hidden", "false");
    emit(posted("sweep"));
    expect(view).toHaveAttribute("data-hidden", "true");
  });

  it("as the view itself, shows every scan", () => {
    const { subscribe, emit } = feed();
    render(<ModelView detections={[]} subscribe={subscribe} />);
    emit(posted("sweep"));
    expect(screen.getByTestId("model-view")).toHaveAttribute(
      "data-hidden",
      "false",
    );
  });
});
