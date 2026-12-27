import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DetectionView } from "@/components/DetectionView";
import type { IdentifiedDetection } from "@/types";

let minted = 0;
/** Unique id per call, the way the tracker guarantees them within a frame. */
const detection = (
  overrides: Partial<IdentifiedDetection> = {},
): IdentifiedDetection => ({
  id: `det-${(minted += 1)}`,
  color: "rgb(0, 255, 0)",
  label: "police",
  score: 0.87,
  box: { xmin: 0.4, ymin: 0.5, xmax: 0.6, ymax: 0.8 },
  ...overrides,
});

/** A frame and viewport of the same size, so boxes map 1:1 to pixels. */
const square = { width: 1000, height: 1000 };

describe("DetectionView", () => {
  it("draws one box per detection", () => {
    render(
      <DetectionView
        detections={[
          detection(),
          detection({ box: { xmin: 0.1, ymin: 0.1, xmax: 0.2, ymax: 0.2 } }),
        ]}
        frame={square}
        viewport={square}
      />,
    );
    expect(screen.getAllByTestId("detection-box")).toHaveLength(2);
  });

  it("places a box where the frame maps it in the viewport", () => {
    render(
      <DetectionView
        detections={[detection()]}
        frame={square}
        viewport={square}
      />,
    );
    const drawn = screen.getByTestId("detection-box");
    expect(drawn.style.left).toBe("400px");
    expect(drawn.style.top).toBe("500px");
    expect(drawn.style.width).toBe("200px");
    expect(drawn.style.height).toBe("300px");
  });

  it("outlines the whole frame as the scan region on a square frame", () => {
    render(<DetectionView detections={[]} frame={square} viewport={square} />);
    const region = screen.getByTestId("scan-region");
    expect(region.style.left).toBe("0px");
    expect(region.style.width).toBe("1000px");
  });

  it("outlines an off-center square where the scan took it", () => {
    render(
      <DetectionView
        detections={[]}
        frame={{ width: 2000, height: 1000 }}
        viewport={{ width: 2000, height: 1000 }}
        center={{ x: 0.75, y: 0.5 }}
      />,
    );
    const region = screen.getByTestId("scan-region");
    expect(region.style.left).toBe("1000px");
    expect(region.style.top).toBe("0px");
    expect(region.style.width).toBe("1000px");
  });

  it("fits its boxes to its own measured box, not to the window's size", () => {
    // A phone's system bars make the two differ: the overlay is 1000 x 2000
    // here while the window reports 1000 x 1800.
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(2000);
    // Reports once, as the browser does when an element is first observed.
    const reports: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(report: () => void) {
          reports.push(report);
        }
        observe() {}
        disconnect() {}
      },
    );
    render(
      <DetectionView
        detections={[]}
        frame={square}
        viewport={{ width: 1000, height: 1800 }}
      />,
    );
    act(() => reports.forEach((report) => report()));
    // A square frame sits centered in the 2000px box: 500px down, not 400.
    expect(screen.getByTestId("scan-region").style.top).toBe("500px");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders nothing but the region outline on a scan with no detections", () => {
    render(<DetectionView detections={[]} frame={square} viewport={square} />);
    expect(screen.queryByTestId("detection-box")).toBeNull();
    expect(screen.getByTestId("scan-region")).toBeInTheDocument();
  });

  it("draws each box and its label in the detection's own color", () => {
    render(
      <DetectionView
        detections={[
          detection({ color: "rgb(255, 0, 0)" }),
          detection({
            color: "rgb(0, 0, 255)",
            box: { xmin: 0.1, ymin: 0.1, xmax: 0.2, ymax: 0.2 },
          }),
        ]}
        frame={square}
        viewport={square}
      />,
    );
    const [first, second] = screen.getAllByTestId("detection-box");
    expect(first.style.borderColor).toBe("rgb(255, 0, 0)");
    expect(second.style.borderColor).toBe("rgb(0, 0, 255)");
    // The label chip follows its box, so the pair reads as one object.
    expect(first.querySelector("span")?.style.color).toBe("rgb(255, 0, 0)");
  });

  it("shows the raw class beside the normalized one only where a fold happened", () => {
    render(
      <DetectionView
        detections={[
          detection({ label: "vehicle", rawLabel: "truck" }),
          detection({
            label: "police",
            box: { xmin: 0.1, ymin: 0.1, xmax: 0.2, ymax: 0.2 },
          }),
        ]}
        frame={square}
        viewport={square}
      />,
    );
    const [folded, direct] = screen.getAllByTestId("detection-box");
    expect(folded.textContent).toContain("vehicle (truck)");
    expect(direct.textContent).toContain("police");
    expect(direct.textContent).not.toContain("(");
  });

  it("gives two boxes clamped to the same corner distinct keys", () => {
    // Two boxes of one class both clamped to the top-left edge produced an
    // identical key under `label:xmin:ymin`. React still renders both, so the
    // only observable symptom is the duplicate-key warning.
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <DetectionView
        detections={[
          detection({ box: { xmin: 0, ymin: 0, xmax: 0.3, ymax: 0.3 } }),
          detection({ box: { xmin: 0, ymin: 0, xmax: 0.5, ymax: 0.5 } }),
        ]}
        frame={square}
        viewport={square}
      />,
    );
    expect(screen.getAllByTestId("detection-box")).toHaveLength(2);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
