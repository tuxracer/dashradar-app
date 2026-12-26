import { useRef, useState } from "react";
import type { PointerEvent, WheelEvent } from "react";
import { Check, ChevronLeft, Undo2 } from "lucide-react";
import { clamp, firstBy } from "remeda";
import type { NormalizedBox } from "@/types";
import {
  EDITOR_BOX_STROKE_PX,
  EDITOR_MAX_ZOOM,
  EDITOR_MIN_BOX_PX,
  EDITOR_TAP_SLOP_PX,
  EDITOR_WHEEL_ZOOM_STEP,
} from "./consts";

export * from "./consts";

type Point = { x: number; y: number };
type Size = { width: number; height: number };

/** How the stage is magnified and shifted, in its own pixels. */
export type EditorView = { scale: number; x: number; y: number };

const UNZOOMED: EditorView = { scale: 1, x: 0, y: 0 };

const unit = (value: number) => clamp(value, { min: 0, max: 1 });

/**
 * The box a drag between two points spans, in fractions of the picture and
 * kept inside it, whichever corner the drag started from.
 */
export const boxBetween = (from: Point, to: Point): NormalizedBox => ({
  xmin: unit(Math.min(from.x, to.x)),
  ymin: unit(Math.min(from.y, to.y)),
  xmax: unit(Math.max(from.x, to.x)),
  ymax: unit(Math.max(from.y, to.y)),
});

/**
 * Which box a tap lands on: the smallest one holding the point, since a box
 * nested in another could not be reached otherwise.
 */
export const boxAt = (
  boxes: readonly NormalizedBox[],
  { x, y }: Point,
): number | undefined =>
  firstBy(
    boxes
      .map((box, index) => ({ box, index }))
      .filter(
        ({ box }) =>
          x >= box.xmin && x <= box.xmax && y >= box.ymin && y <= box.ymax,
      ),
    ({ box }) => (box.xmax - box.xmin) * (box.ymax - box.ymin),
  )?.index;

/**
 * The view at a new scale in which whatever sat under `from` now sits under
 * `to`, both in stage pixels. Held between no zoom and the most allowed, and
 * never shifted far enough to show past the stage's own edge.
 */
export const moveView = (
  view: EditorView,
  from: Point,
  to: Point,
  scale: number,
  stage: Size,
): EditorView => {
  const next = clamp(scale, { min: 1, max: EDITOR_MAX_ZOOM });
  const shift = (start: number, end: number, offset: number, extent: number) =>
    clamp(end - ((start - offset) / view.scale) * next, {
      min: extent * (1 - next),
      max: 0,
    });
  return {
    scale: next,
    x: shift(from.x, to.x, view.x, stage.width),
    y: shift(from.y, to.y, view.y, stage.height),
  };
};

const midpoint = (a: Point, b: Point): Point => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

type BoxOutlineProps = {
  box: NormalizedBox;
  scale: number;
  className: string;
};

const BoxOutline = ({ box, scale, className }: BoxOutlineProps) => (
  <span
    className={`pointer-events-none absolute ${className}`}
    style={{
      left: `${box.xmin * 100}%`,
      top: `${box.ymin * 100}%`,
      width: `${(box.xmax - box.xmin) * 100}%`,
      height: `${(box.ymax - box.ymin) * 100}%`,
      borderWidth: `${EDITOR_BOX_STROKE_PX / scale}px`,
    }}
  />
);

type BoxEditorProps = {
  /** The picture to draw over. The stage is empty until there is one. */
  src?: string;
  /** Boxes to start from, as fractions of the picture. */
  initial?: readonly NormalizedBox[];
  /**
   * Boxes shown dashed for reference and left out of what is saved, unless
   * one is tapped to take it.
   */
  reference?: readonly NormalizedBox[];
  /** One line saying what to draw. */
  hint: string;
  /** Whether a save is out, which holds the buttons until it ends. */
  saving: boolean;
  onSave: (boxes: readonly NormalizedBox[]) => void;
  onCancel: () => void;
};

/**
 * A full-screen picture to draw boxes over. One finger drags a box, two pinch
 * and pan, and a tap takes a reference box or removes a drawn one. Every
 * position is read off the picture's own on-screen rectangle, so the drawing
 * math never needs to know how far in the view is.
 */
export const BoxEditor = ({
  src,
  initial = [],
  reference = [],
  hint,
  saving,
  onSave,
  onCancel,
}: BoxEditorProps) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  // Every pointer that is down, where it last was on screen.
  const pointers = useRef(new Map<number, Point>());
  // The view and finger positions a pinch started from, while one is on.
  const pinch = useRef<{ view: EditorView; mid: Point; spread: number }>(
    undefined,
  );
  const [aspect, setAspect] = useState(1);
  const [view, setView] = useState(UNZOOMED);
  const [boxes, setBoxes] = useState<readonly NormalizedBox[]>(initial);
  const [draft, setDraft] = useState<{
    pointerId: number;
    down: Point;
    from: Point;
    to: Point;
  }>();

  const onStage = (client: Point): Point => {
    const rect = stageRef.current?.getBoundingClientRect();
    return { x: client.x - (rect?.left ?? 0), y: client.y - (rect?.top ?? 0) };
  };
  const stageSize = (): Size => {
    const rect = stageRef.current?.getBoundingClientRect();
    return { width: rect?.width ?? 0, height: rect?.height ?? 0 };
  };
  /** A screen position as fractions of the picture, wherever the view is. */
  const onPicture = (client: Point): Point | undefined => {
    const rect = sheetRef.current?.getBoundingClientRect();
    return rect && rect.width > 0 && rect.height > 0
      ? {
          x: (client.x - rect.left) / rect.width,
          y: (client.y - rect.top) / rect.height,
        }
      : undefined;
  };
  const heldPair = (): [Point, Point] | undefined => {
    const [first, second] = [...pointers.current.values()];
    return first && second ? [first, second] : undefined;
  };

  const tap = (point: Point) => {
    const mine = boxAt(boxes, point);
    if (mine !== undefined) {
      setBoxes(boxes.filter((_, index) => index !== mine));
      return;
    }
    const theirs = boxAt(reference, point);
    if (theirs !== undefined) {
      setBoxes([...boxes, reference[theirs]]);
    }
  };

  const handleDown = (event: PointerEvent<HTMLDivElement>) => {
    const client = { x: event.clientX, y: event.clientY };
    // Absent in jsdom, and a pointer that cannot be captured still draws.
    event.currentTarget.setPointerCapture?.(event.pointerId);
    pointers.current.set(event.pointerId, client);
    const pair = heldPair();
    if (pair) {
      // A second finger turns the gesture into a pinch and drops the box the
      // first had started.
      setDraft(undefined);
      pinch.current ??= {
        view,
        mid: onStage(midpoint(...pair)),
        spread: Math.max(distance(...pair), 1),
      };
      return;
    }
    const from = onPicture(client);
    if (from) {
      setDraft({ pointerId: event.pointerId, down: client, from, to: from });
    }
  };

  const handleMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) {
      return;
    }
    const client = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, client);
    const pair = heldPair();
    const started = pinch.current;
    if (started && pair) {
      setView(
        moveView(
          started.view,
          started.mid,
          onStage(midpoint(...pair)),
          (started.view.scale * distance(...pair)) / started.spread,
          stageSize(),
        ),
      );
      return;
    }
    const to = onPicture(client);
    if (draft?.pointerId === event.pointerId && to) {
      setDraft({ ...draft, to });
    }
  };

  const release = (event: PointerEvent<HTMLDivElement>): boolean => {
    pointers.current.delete(event.pointerId);
    const pinching = pinch.current !== undefined;
    if (pointers.current.size < 2) {
      pinch.current = undefined;
    }
    return pinching;
  };

  const handleUp = (event: PointerEvent<HTMLDivElement>) => {
    // The finger left over from a pinch draws nothing until it is put down
    // again.
    if (release(event) || draft?.pointerId !== event.pointerId) {
      return;
    }
    setDraft(undefined);
    const client = { x: event.clientX, y: event.clientY };
    const to = onPicture(client) ?? draft.to;
    if (distance(client, draft.down) < EDITOR_TAP_SLOP_PX) {
      tap(to);
      return;
    }
    const box = boxBetween(draft.from, to);
    const rect = sheetRef.current?.getBoundingClientRect();
    if (
      rect &&
      (box.xmax - box.xmin) * rect.width >= EDITOR_MIN_BOX_PX &&
      (box.ymax - box.ymin) * rect.height >= EDITOR_MIN_BOX_PX
    ) {
      setBoxes([...boxes, box]);
    }
  };

  const handleCancel = (event: PointerEvent<HTMLDivElement>) => {
    release(event);
    if (draft?.pointerId === event.pointerId) {
      setDraft(undefined);
    }
  };

  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    const at = onStage({ x: event.clientX, y: event.clientY });
    const factor =
      event.deltaY < 0 ? EDITOR_WHEEL_ZOOM_STEP : 1 / EDITOR_WHEEL_ZOOM_STEP;
    setView(moveView(view, at, at, view.scale * factor, stageSize()));
  };

  const button =
    "flex min-h-14 flex-1 items-center justify-center gap-2 rounded-xl border px-4 text-base font-bold tracking-[0.12em] transition active:scale-[0.97] disabled:opacity-40 motion-reduce:transition-none landscape:flex-none";
  return (
    <div
      data-testid="box-editor"
      className="fixed inset-0 z-10 flex animate-swap-in flex-col bg-surface motion-reduce:animate-none landscape:flex-row"
    >
      <div
        ref={stageRef}
        data-testid="box-editor-stage"
        onPointerDown={handleDown}
        onPointerMove={handleMove}
        onPointerUp={handleUp}
        onPointerCancel={handleCancel}
        onWheel={handleWheel}
        className="relative min-h-0 min-w-0 flex-1 cursor-crosshair touch-none select-none overflow-hidden bg-black [container-type:size]"
      >
        <div
          className="absolute inset-0 flex origin-top-left items-center justify-center"
          style={{
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}
        >
          <div
            ref={sheetRef}
            className="relative"
            style={{
              aspectRatio: aspect,
              // As large as fits the stage on both axes at the picture's shape.
              width: `min(100cqw, calc(100cqh * ${aspect}))`,
            }}
          >
            {src && (
              <img
                src={src}
                alt=""
                draggable={false}
                onLoad={({ currentTarget }) => {
                  if (currentTarget.naturalHeight > 0) {
                    setAspect(
                      currentTarget.naturalWidth / currentTarget.naturalHeight,
                    );
                  }
                }}
                className="pointer-events-none absolute inset-0 h-full w-full"
              />
            )}
            {reference.map((box, index) => (
              <BoxOutline
                // Boxes have no identity beyond their place in the list.
                key={index}
                box={box}
                scale={view.scale}
                className="border-dashed border-white/60"
              />
            ))}
            {boxes.map((box, index) => (
              <BoxOutline
                key={index}
                box={box}
                scale={view.scale}
                className="border-hud-amber bg-hud-amber/10"
              />
            ))}
            {draft && (
              <BoxOutline
                box={boxBetween(draft.from, draft.to)}
                scale={view.scale}
                className="border-hud-amber"
              />
            )}
          </div>
        </div>
      </div>

      <div className="flex shrink-0 flex-col gap-3 px-6 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4 landscape:w-64 landscape:py-[max(1.25rem,env(safe-area-inset-top))] landscape:pl-5 landscape:pr-[max(1.25rem,env(safe-area-inset-right))]">
        <span className="text-sm font-medium text-white/60">{hint}</span>
        <span
          data-testid="box-editor-count"
          className="text-3xl font-bold tabular-nums leading-none text-white landscape:mb-auto"
        >
          {boxes.length} {boxes.length === 1 ? "BOX" : "BOXES"}
        </span>
        <div className="flex gap-2 landscape:flex-col">
          <button
            type="button"
            data-testid="box-editor-cancel"
            disabled={saving}
            onClick={onCancel}
            className={`${button} border-white/25 text-white/90`}
          >
            <ChevronLeft className="h-5 w-5 shrink-0" strokeWidth={2} />
            CANCEL
          </button>
          <button
            type="button"
            data-testid="box-editor-undo"
            disabled={saving || boxes.length === 0}
            onClick={() => setBoxes(boxes.slice(0, -1))}
            className={`${button} border-white/25 text-white/90`}
          >
            <Undo2 className="h-5 w-5 shrink-0" strokeWidth={2.5} />
            UNDO
          </button>
          <button
            type="button"
            data-testid="box-editor-save"
            disabled={saving || boxes.length === 0}
            onClick={() => onSave(boxes)}
            className={`${button} border-hud-amber bg-hud-amber text-surface`}
          >
            <Check className="h-5 w-5 shrink-0" strokeWidth={2.5} />
            SAVE
          </button>
        </div>
      </div>
    </div>
  );
};
