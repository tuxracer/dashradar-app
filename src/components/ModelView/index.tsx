import { useEffect, useRef } from "react";
import type { FramePoint } from "@/workers/detection/inference";
import { INPUT_SIZE } from "@/workers/detection/consts";
import type { Size } from "@/lib/detection";
import { mapBoxToRegion, scanRegionBox } from "@/lib/detection";
import type { ModelFrameListener } from "@/lib/modelFrame";
import type { ScanViewKind } from "@/lib/scanPlanner";
import type { IdentifiedDetection } from "@/types";

type ModelViewProps = {
  /** The last scan's raw detections, in full-frame normalized coordinates. */
  detections: IdentifiedDetection[];
  /** Size of the frame that scan was cut from; absent before the first scan. */
  frame?: Size;
  center?: FramePoint;
  side?: number;
  /** Which kind of scan the picture is, named in its corner. */
  view?: ScanViewKind;
  /** Registers for the picture behind each answered scan. */
  subscribe: (listener: ModelFrameListener) => () => void;
};

const percent = (fraction: number) => `${fraction * 100}%`;

/**
 * Developer-only view of the picture the model was handed for the last scan:
 * the scanned square alone, at the model's input resolution and unsmoothed, so
 * what is on the glass is the detail the model had. It is a still that changes
 * once per answered scan, and the boxes over it are that same scan's, so the
 * two never disagree the way a live feed and a late result do.
 */
export const ModelView = ({
  detections,
  frame,
  center,
  side,
  view,
  subscribe,
}: ModelViewProps) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(
    () =>
      subscribe((picture) => {
        canvas.current?.getContext("2d")?.drawImage(picture, 0, 0);
      }),
    [subscribe],
  );
  const region = frame && scanRegionBox(frame, center, side);
  return (
    <div
      data-testid="model-view"
      className="pointer-events-none absolute inset-0 flex items-center justify-center [container-type:size]"
    >
      <div className="relative aspect-square w-[min(100cqw,100cqh)] overflow-hidden">
        <canvas
          ref={canvas}
          width={INPUT_SIZE}
          height={INPUT_SIZE}
          className="h-full w-full [image-rendering:pixelated]"
        />
        {view && (
          <span className="absolute bottom-2 left-2 bg-surface/80 px-2 text-sm font-semibold uppercase tracking-[0.08em] text-white">
            {view} · {INPUT_SIZE}×{INPUT_SIZE}
          </span>
        )}
        {region &&
          detections.map((detection) => {
            const box = mapBoxToRegion(detection.box, region);
            return (
              <div
                key={detection.id}
                data-testid="model-view-box"
                className="absolute border-2"
                style={{
                  left: percent(box.xmin),
                  top: percent(box.ymin),
                  width: percent(box.xmax - box.xmin),
                  height: percent(box.ymax - box.ymin),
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
    </div>
  );
};
