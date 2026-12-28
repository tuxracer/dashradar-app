import { useEffect, useRef, useState } from "react";
import { isDeepEqual } from "remeda";
import type { FramePoint } from "@/workers/detection/inference";
import { INPUT_SIZE } from "@/workers/detection/consts";
import type { Size } from "@/lib/detection";
import { mapBoxToRegion, scanRegionBox } from "@/lib/detection";
import type { ModelFrameListener, ModelFrameView } from "@/lib/modelFrame";
import { drawPatchWave } from "@/lib/patchWave";
import type { IdentifiedDetection } from "@/types";

type ModelViewProps = {
  /** The last answered scan's raw detections, in full-frame coordinates. */
  detections: IdentifiedDetection[];
  /** Size of the frame that scan was cut from; absent before the first scan. */
  frame?: Size;
  /** Where that scan's square was centered. */
  center?: FramePoint;
  /** Edge of that scan's square in frame pixels. */
  side?: number;
  /** Registers for each posted frame's picture and how its scan ended. */
  subscribe: (listener: ModelFrameListener) => () => void;
  /**
   * Whether this is laid over some other view to show second looks alone: it
   * covers that view while a look is the scan in hand and is hidden otherwise.
   */
  looksOnly?: boolean;
};

/** The picture on the glass and what has become of its scan. */
type Shown = {
  view: ModelFrameView;
  phase: "scanning" | "answered" | "skipped";
};

const percent = (fraction: number) => `${fraction * 100}%`;

const reducedMotion = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Developer-only view of the picture the model is reading: the scanned square
 * alone, at the model's input resolution and unsmoothed, so what is on the
 * glass is the detail the model has. The picture changes as each frame is
 * posted, and the boxes are drawn only once that same frame is answered, so
 * they are never the last scan's over this one's picture. A second look gets a
 * wave of tiles crossing it for about as long as the last answer took, on rAF
 * only while that scan is out, and not at all under reduced motion. Laid over
 * another view with `looksOnly`, it stays mounted and hidden between looks,
 * since the picture has to be drawn as the frame is posted, and leaves the
 * glass when the next ordinary scan is posted, which is what gives the look's
 * boxes a scan's length on screen.
 */
export const ModelView = ({
  detections,
  frame,
  center,
  side,
  subscribe,
  looksOnly = false,
}: ModelViewProps) => {
  const picture = useRef<HTMLCanvasElement>(null);
  const wave = useRef<HTMLCanvasElement>(null);
  const [shown, setShown] = useState<Shown>();

  useEffect(() => {
    let frameId: number | undefined;
    const stopWave = () => {
      if (frameId !== undefined) {
        cancelAnimationFrame(frameId);
        frameId = undefined;
      }
      wave.current?.getContext("2d")?.clearRect(0, 0, INPUT_SIZE, INPUT_SIZE);
    };
    const startWave = (durationMs: number) => {
      const context = wave.current?.getContext("2d");
      if (!context || durationMs <= 0 || reducedMotion()) {
        return;
      }
      const startedAt = performance.now();
      const step = (now: number) => {
        const progress = (now - startedAt) / durationMs;
        drawPatchWave(context, INPUT_SIZE, progress);
        // Parked once the wave is across: a late answer finds a clear picture.
        frameId = progress < 1 ? requestAnimationFrame(step) : undefined;
      };
      frameId = requestAnimationFrame(step);
    };
    const unsubscribe = subscribe((event) => {
      stopWave();
      if (event.type !== "posted") {
        setShown((current) => current && { ...current, phase: event.type });
        return;
      }
      picture.current?.getContext("2d")?.drawImage(event.picture, 0, 0);
      setShown({ view: event.view, phase: "scanning" });
      // Only a second look: the wave marks the scan that zoomed in, and on
      // every scan it would say nothing.
      if (event.view.kind === "look") {
        startWave(event.expectedMs);
      }
    });
    return () => {
      unsubscribe();
      stopWave();
    };
  }, [subscribe]);

  // The scan in hand is this picture's only if it read the same square: with
  // the sweep on, the last answered scan is often the other position's.
  const answered =
    shown?.phase === "answered" &&
    isDeepEqual(shown.view.center, center) &&
    shown.view.side === side;
  const region = answered && frame && scanRegionBox(frame, center, side);
  const hidden = looksOnly && shown?.view.kind !== "look";
  return (
    <div
      data-testid="model-view"
      data-hidden={hidden}
      className={`pointer-events-none absolute inset-0 flex items-center justify-center [container-type:size] ${
        looksOnly ? "z-30 bg-surface" : ""
      } ${hidden ? "invisible" : ""}`}
    >
      <div className="relative aspect-square w-[min(100cqw,100cqh)] overflow-hidden">
        <canvas
          ref={picture}
          width={INPUT_SIZE}
          height={INPUT_SIZE}
          className="h-full w-full [image-rendering:pixelated]"
        />
        <canvas
          ref={wave}
          width={INPUT_SIZE}
          height={INPUT_SIZE}
          className="absolute inset-0 h-full w-full"
        />
        {shown && (
          <span className="absolute bottom-2 left-2 bg-surface/80 px-2 text-sm font-semibold uppercase tracking-[0.08em] text-white">
            {shown.view.kind} · {INPUT_SIZE}×{INPUT_SIZE}
            {shown.phase === "skipped" && " · no change"}
          </span>
        )}
        {region &&
          detections.map((detection) => {
            const box = mapBoxToRegion(detection.box, region);
            return (
              <div
                key={detection.id}
                data-testid="model-view-box"
                className="absolute border-2 motion-safe:animate-scope-in"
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
