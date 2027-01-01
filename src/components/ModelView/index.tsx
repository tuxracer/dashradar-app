import { useEffect, useRef, useState } from "react";
import { firstBy, isDeepEqual } from "remeda";
import type { FramePoint } from "@/workers/detection/inference";
import { INPUT_SIZE } from "@/workers/detection/consts";
import type { Size } from "@/lib/detection";
import { mapBoxToRegion, scanRegionBox } from "@/lib/detection";
import type { ModelFrameListener, ModelFrameView } from "@/lib/modelFrame";
import { drawPatchWave } from "@/lib/patchWave";
import type { IdentifiedDetection } from "@/types";
import {
  LOOK_RESULT_HOLD_MS,
  LOOK_WAVE_MIN_MS,
  NO_DETECTION_TEXT,
} from "./consts";

export * from "./consts";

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

/** What an answered scan found, with the picture it was found in. */
type Result = {
  view: ModelFrameView;
  detections: IdentifiedDetection[];
  region: ReturnType<typeof scanRegionBox>;
};

/** The picture on the glass and what has become of its scan. */
type Shown = {
  view: ModelFrameView;
  phase: "scanning" | "answered" | "skipped";
  /** Whether the wave still has the glass, so the result is not drawn yet. */
  waving: boolean;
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
 * wave of tiles crossing it for about as long as the last answer took and
 * never less than LOOK_WAVE_MIN_MS, with a sooner answer drawn only once that
 * has passed; it runs on rAF, and not at all under reduced motion. Laid over
 * another view with `looksOnly`, it stays mounted and hidden between looks,
 * since the picture has to be drawn as the frame is posted. There an answered
 * look says outright what it found or that it found nothing, and holds that
 * for LOOK_RESULT_HOLD_MS before an ordinary scan may take the glass back.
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
    let waveStartedAt: number | undefined;
    const stopWave = () => {
      if (frameId !== undefined) {
        cancelAnimationFrame(frameId);
        frameId = undefined;
      }
      waveStartedAt = undefined;
      wave.current?.getContext("2d")?.clearRect(0, 0, INPUT_SIZE, INPUT_SIZE);
    };
    const startWave = (expectedMs: number) => {
      const context = wave.current?.getContext("2d");
      if (!context || reducedMotion()) {
        return false;
      }
      const durationMs = Math.max(expectedMs, LOOK_WAVE_MIN_MS);
      const startedAt = performance.now();
      waveStartedAt = startedAt;
      const step = (now: number) => {
        const progress = (now - startedAt) / durationMs;
        drawPatchWave(context, INPUT_SIZE, progress);
        // Parked once the wave is across: a late answer finds a clear picture.
        frameId = progress < 1 ? requestAnimationFrame(step) : undefined;
      };
      frameId = requestAnimationFrame(step);
      return true;
    };
    // Laid over another view: whether the frame out now is the look on the
    // glass, whether its result is being held there, and whether an ordinary
    // scan has been posted behind it meanwhile.
    let lookOut = false;
    let holdTimer: number | undefined;
    let superseded = false;
    // Set while an answer is waiting for the wave's minimum to pass.
    let revealTimer: number | undefined;
    const hold = () => {
      holdTimer = window.setTimeout(() => {
        holdTimer = undefined;
        if (superseded) {
          setShown(undefined);
        }
      }, LOOK_RESULT_HOLD_MS);
    };
    const unsubscribe = subscribe((event) => {
      if (looksOnly && event.type === "posted" && event.view.kind !== "look") {
        // An ordinary scan takes the glass back, once any result has had its
        // moment. Its picture is never drawn here.
        lookOut = false;
        if (holdTimer === undefined && revealTimer === undefined) {
          stopWave();
          setShown(undefined);
        } else {
          superseded = true;
        }
        return;
      }
      // The end of an ordinary scan is not this look's.
      if (looksOnly && event.type !== "posted" && !lookOut) {
        return;
      }
      if (event.type !== "posted") {
        const waitMs =
          waveStartedAt === undefined
            ? 0
            : LOOK_WAVE_MIN_MS - (performance.now() - waveStartedAt);
        const waiting = waitMs > 0;
        // The phase changes now even when the result waits: the scan in hand
        // is this one's only until the next is answered.
        setShown(
          (current) =>
            current && { ...current, phase: event.type, waving: waiting },
        );
        lookOut = false;
        if (!waiting) {
          stopWave();
          if (looksOnly) {
            hold();
          }
          return;
        }
        revealTimer = window.setTimeout(() => {
          revealTimer = undefined;
          stopWave();
          setShown((current) => current && { ...current, waving: false });
          if (looksOnly) {
            hold();
          }
        }, waitMs);
        return;
      }
      stopWave();
      window.clearTimeout(holdTimer);
      window.clearTimeout(revealTimer);
      holdTimer = undefined;
      revealTimer = undefined;
      superseded = false;
      lookOut = event.view.kind === "look";
      picture.current?.getContext("2d")?.drawImage(event.picture, 0, 0);
      // Only a second look: the wave marks the scan that zoomed in, and on
      // every scan it would say nothing.
      const waving = event.view.kind === "look" && startWave(event.expectedMs);
      setShown({ view: event.view, phase: "scanning", waving });
    });
    return () => {
      window.clearTimeout(holdTimer);
      window.clearTimeout(revealTimer);
      unsubscribe();
      stopWave();
    };
  }, [subscribe, looksOnly]);

  // The scan in hand is this picture's only if it read the same square: with
  // the sweep on, the last answered scan is often the other position's.
  const answered =
    shown?.phase === "answered" &&
    isDeepEqual(shown.view.center, center) &&
    shown.view.side === side;
  // Kept with the picture it belongs to: while a look's result is held, the
  // scan in hand moves on to the next ones, and theirs are not this picture's.
  const [result, setResult] = useState<Result>();
  const shownView = shown?.view;
  // Taken while the answer and the scan in hand agree, and again if that scan
  // changes: a look at the square the last one read is answered a moment
  // before its own scan is the one in hand.
  if (
    answered &&
    frame &&
    shownView &&
    (result?.view !== shownView || !isDeepEqual(result.detections, detections))
  ) {
    setResult({
      view: shownView,
      detections,
      region: scanRegionBox(frame, center, side),
    });
  }
  const read =
    result && result.view === shownView && !shown?.waving ? result : undefined;
  const strongest = read && firstBy(read.detections, [(d) => d.score, "desc"]);
  const hidden = looksOnly && shown?.view.kind !== "look";
  return (
    <div
      data-testid="model-view"
      data-hidden={hidden}
      className={`pointer-events-none absolute inset-0 flex items-center justify-center [container-type:size] ${
        looksOnly ? "z-30 bg-surface" : ""
      } ${hidden ? "invisible" : ""}`}
    >
      <div
        data-feed-picture={looksOnly ? undefined : ""}
        className="relative aspect-square w-[min(100cqw,100cqh)] overflow-hidden"
      >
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
        {looksOnly && read && (
          <span
            data-testid="model-view-verdict"
            className={`absolute inset-x-0 top-0 px-3 py-2 text-center text-2xl font-bold uppercase tracking-[0.14em] motion-safe:animate-scope-in ${
              strongest
                ? "bg-hud-amber text-surface"
                : "bg-surface/80 text-white"
            }`}
          >
            {strongest
              ? `${strongest.label} ${Math.round(strongest.score * 100)}%`
              : NO_DETECTION_TEXT}
          </span>
        )}
        {read &&
          read.detections.map((detection) => {
            const box = mapBoxToRegion(detection.box, read.region);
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
