import { useEffect, useRef, useState } from "react";
import type { FramePoint } from "@/workers/detection/inference";
import type { Size } from "@/lib/detection";
import { mapBoxToViewport, scanRegionBox } from "@/lib/detection";
import type { IdentifiedDetection } from "@/types";

type DetectionViewProps = {
  /**
   * The scan's raw per-frame detections, in full-frame normalized
   * coordinates. Boxes vanish on the first scan that stops seeing them: this
   * shows the model's own output, not the coasted tracks the meter reads.
   */
  detections: IdentifiedDetection[];
  /** Intrinsic size of the frame the detections were computed on. */
  frame: Size;
  /**
   * The window's size, used only until this overlay has measured its own box
   * (and where it cannot, as in tests).
   */
  viewport: Size;
  /** Where the scanned square was centered; the frame's middle when absent. */
  center?: FramePoint;
  /** Edge of that square in frame pixels; the short edge when absent. */
  side?: number;
};

/**
 * Developer-only overlay drawing the model's boxes over the live feed. Boxes lag
 * by up to a scan and are not interpolated, since a box's real position is the
 * only honest thing to show. The dashed outline is the region the model is shown
 * at all; without it a vehicle the crop never covered looks like a miss.
 * Geometry goes through mapBoxToViewport, so the feed has to be object-fit:
 * contain. It maps into this overlay's own measured box, which fills the same
 * parent the feed fills, never into the window's size: on a phone the two
 * differ by the system bars, and every box lands that far off.
 */
export const DetectionView = ({
  detections,
  frame,
  viewport,
  center,
  side,
}: DetectionViewProps) => {
  const overlay = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<Size>();
  useEffect(() => {
    const element = overlay.current;
    if (!element || typeof ResizeObserver === "undefined") {
      return;
    }
    const watcher = new ResizeObserver(() => {
      setMeasured({
        width: element.clientWidth,
        height: element.clientHeight,
      });
    });
    watcher.observe(element);
    return () => {
      watcher.disconnect();
    };
  }, []);
  const fitted =
    measured && measured.width > 0 && measured.height > 0 ? measured : viewport;
  const region = mapBoxToViewport(
    scanRegionBox(frame, center, side),
    frame,
    fitted,
  );
  return (
    <div
      ref={overlay}
      data-testid="detection-view"
      className="pointer-events-none absolute inset-0"
    >
      <div
        data-testid="scan-region"
        className="absolute border-2 border-dashed border-[#f0f]"
        style={{
          left: Math.round(region.left),
          top: Math.round(region.top),
          width: Math.round(region.width),
          height: Math.round(region.height),
        }}
      />
      {detections.map((detection) => {
        const drawn = mapBoxToViewport(detection.box, frame, fitted);
        return (
          <div
            // The object's identity, so a box that persists across scans keeps
            // its DOM node even as the list reorders around it.
            key={detection.id}
            data-testid="detection-box"
            className="absolute border-2"
            style={{
              left: Math.round(drawn.left),
              top: Math.round(drawn.top),
              width: Math.round(drawn.width),
              height: Math.round(drawn.height),
              borderColor: detection.color,
            }}
          >
            <span
              className="absolute left-0 top-full whitespace-nowrap bg-surface/80 px-1 text-sm font-semibold uppercase tracking-[0.08em]"
              style={{ color: detection.color }}
            >
              {detection.rawLabel
                ? `${detection.label} (${detection.rawLabel})`
                : detection.label}{" "}
              {Math.round(detection.score * 100)}%
            </span>
          </div>
        );
      })}
    </div>
  );
};
