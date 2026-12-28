import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOOK_RESULT_HOLD_MS, ModelView } from "@/components/ModelView";
import type { ModelFrameEvent, ModelFrameListener } from "@/lib/modelFrame";
import type { IdentifiedDetection } from "@/types";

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
  });

  it("says what a look found, or that it found nothing", () => {
    const look = posted("look");
    const scanOf = (detections: IdentifiedDetection[]) => ({
      detections,
      frame: { width: 100, height: 100 },
      center: { x: 5, y: 5 },
      side: 10,
    });
    const { subscribe, emit } = feed();
    const { rerender } = render(
      <ModelView looksOnly detections={[]} subscribe={subscribe} />,
    );
    emit(look);
    // Nothing is claimed while the scan is still out.
    expect(screen.queryByTestId("model-view-verdict")).toBeNull();
    emit({ type: "answered" });
    rerender(<ModelView looksOnly {...scanOf([])} subscribe={subscribe} />);
    const empty = screen.getByTestId("model-view-verdict").textContent;
    emit(posted("look"));
    emit({ type: "answered" });
    rerender(
      <ModelView
        looksOnly
        {...scanOf([
          {
            id: "a",
            color: "red",
            label: "police",
            score: 0.87,
            box: { xmin: 0.01, ymin: 0.01, xmax: 0.02, ymax: 0.02 },
          },
        ])}
        subscribe={subscribe}
      />,
    );
    const found = screen.getByTestId("model-view-verdict").textContent;
    expect(found).toContain("police");
    expect(found).toContain("87%");
    expect(found).not.toBe(empty);
  });

  it("holds a look's result for a moment before an ordinary scan takes the glass back", () => {
    vi.useFakeTimers();
    const { subscribe, emit } = feed();
    render(<ModelView looksOnly detections={[]} subscribe={subscribe} />);
    const view = screen.getByTestId("model-view");
    emit(posted("look"));
    emit({ type: "answered" });
    // The next scans land while the result is still being read.
    emit(posted("sweep"));
    emit({ type: "answered" });
    expect(view).toHaveAttribute("data-hidden", "false");
    act(() => {
      vi.advanceTimersByTime(LOOK_RESULT_HOLD_MS);
    });
    expect(view).toHaveAttribute("data-hidden", "true");
    vi.useRealTimers();
  });

  it("keeps the glass for a second look that follows straight on", () => {
    vi.useFakeTimers();
    const { subscribe, emit } = feed();
    render(<ModelView looksOnly detections={[]} subscribe={subscribe} />);
    emit(posted("look"));
    emit({ type: "answered" });
    emit(posted("look"));
    act(() => {
      vi.advanceTimersByTime(LOOK_RESULT_HOLD_MS);
    });
    // The first look's hold must not close the second.
    expect(screen.getByTestId("model-view")).toHaveAttribute(
      "data-hidden",
      "false",
    );
    vi.useRealTimers();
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
