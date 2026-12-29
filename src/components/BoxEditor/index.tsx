import { useRef, useState } from "react";
import type { PointerEvent, WheelEvent } from "react";
import { Check, ChevronLeft, Trash2 } from "lucide-react";
import { clamp, firstBy } from "remeda";
import type { NormalizedBox } from "@/types";
import {
  EDITOR_BOX_STROKE_PX,
  EDITOR_HANDLE_PX,
  EDITOR_HANDLE_REACH_PX,
  EDITOR_MAX_ZOOM,
  EDITOR_MIN_BOX_PX,
  EDITOR_TAP_SLOP_PX,
  EDITOR_WHEEL_ZOOM_STEP,
} from "./consts";
import { useEscapeKey } from "@/utils/useEscapeKey";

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

/** What a finger put down on the selected box takes hold of. */
export type BoxHold =
  | { kind: "move" }
  | {
      kind: "resize";
      /** The opposite corner, which stays where it is. */
      anchor: Point;
      /** From the finger to the corner it took, so the corner does not jump. */
      offset: Point;
    };

/**
 * What a point takes hold of on a box drawn at `size` screen pixels: a corner
 * within a fingertip's reach, the box itself anywhere else inside it, or
 * nothing. Inside a small box the corners' reach shrinks with it, so there is
 * always a middle left to move it by.
 */
export const holdOn = (
  box: NormalizedBox,
  point: Point,
  size: Size,
): BoxHold | undefined => {
  const inside =
    point.x >= box.xmin &&
    point.x <= box.xmax &&
    point.y >= box.ymin &&
    point.y <= box.ymax;
  const short = Math.min(
    (box.xmax - box.xmin) * size.width,
    (box.ymax - box.ymin) * size.height,
  );
  const reach = inside
    ? Math.min(EDITOR_HANDLE_REACH_PX, short / 3)
    : EDITOR_HANDLE_REACH_PX;
  const corner = firstBy(
    [
      { x: box.xmin, y: box.ymin, anchor: { x: box.xmax, y: box.ymax } },
      { x: box.xmax, y: box.ymin, anchor: { x: box.xmin, y: box.ymax } },
      { x: box.xmin, y: box.ymax, anchor: { x: box.xmax, y: box.ymin } },
      { x: box.xmax, y: box.ymax, anchor: { x: box.xmin, y: box.ymin } },
    ].map((at) => ({
      ...at,
      away: Math.hypot(
        (at.x - point.x) * size.width,
        (at.y - point.y) * size.height,
      ),
    })),
    ({ away }) => away,
  );
  if (corner && corner.away <= reach) {
    return {
      kind: "resize",
      anchor: corner.anchor,
      offset: { x: corner.x - point.x, y: corner.y - point.y },
    };
  }
  return inside ? { kind: "move" } : undefined;
};

/** A box slid by a distance, stopped whole at the picture's edge. */
export const slideBox = (box: NormalizedBox, by: Point): NormalizedBox => {
  const dx = clamp(by.x, { min: -box.xmin, max: 1 - box.xmax });
  const dy = clamp(by.y, { min: -box.ymin, max: 1 - box.ymax });
  return {
    xmin: box.xmin + dx,
    ymin: box.ymin + dy,
    xmax: box.xmax + dx,
    ymax: box.ymax + dy,
  };
};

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
  className: string;
};

const BoxOutline = ({ box, className }: BoxOutlineProps) => (
  <span
    className={`pointer-events-none absolute ${className}`}
    style={{
      left: `${box.xmin * 100}%`,
      top: `${box.ymin * 100}%`,
      width: `${(box.xmax - box.xmin) * 100}%`,
      height: `${(box.ymax - box.ymin) * 100}%`,
      borderWidth: EDITOR_BOX_STROKE_PX,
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
  /** What the button that saves reads. */
  saveLabel?: string;
  /**
   * What that button reads with nothing drawn, for a caller that takes a
   * picture with no boxes. Without it the button is held until there is one.
   */
  emptySaveLabel?: string;
  /** Whether a save is out, which holds the buttons until it ends. */
  saving: boolean;
  onSave: (boxes: readonly NormalizedBox[]) => void;
  onCancel: () => void;
};

/** The finger that is down and what it is doing, with where it started. */
type Gesture = { pointerId: number; down: Point; from: Point } & (
  | { kind: "draw"; to: Point }
  // Moving or resizing the selected box, which is put back as `box` if the
  // gesture turns out to be a tap or a pinch.
  | { kind: "edit"; hold: BoxHold; index: number; box: NormalizedBox }
);

/**
 * A full-screen picture to draw boxes over. One finger drags a box, two pinch
 * and pan, and a tap selects a drawn box or takes a reference one. The
 * selected box moves by its middle and resizes by its corners. Every
 * position is read off the picture's own on-screen rectangle, so the drawing
 * math never needs to know how far in the view is.
 */
export const BoxEditor = ({
  src,
  initial = [],
  reference = [],
  hint,
  saveLabel = "SAVE",
  emptySaveLabel,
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
  const [selected, setSelected] = useState<number>();
  const [gesture, setGesture] = useState<Gesture>();
  // Held while a save is out, like the button it stands in for.
  useEscapeKey(onCancel, !saving);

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

  const sheetSize = (): Size | undefined => {
    const rect = sheetRef.current?.getBoundingClientRect();
    return rect && { width: rect.width, height: rect.height };
  };
  const bigEnough = (box: NormalizedBox): boolean => {
    const size = sheetSize();
    return (
      size !== undefined &&
      (box.xmax - box.xmin) * size.width >= EDITOR_MIN_BOX_PX &&
      (box.ymax - box.ymin) * size.height >= EDITOR_MIN_BOX_PX
    );
  };
  const replaced = (index: number, box: NormalizedBox) =>
    boxes.map((held, at) => (at === index ? box : held));
  /** Drops the gesture in hand, undoing whatever it had done to a box. */
  const abandon = (held: Gesture | undefined) => {
    setGesture(undefined);
    if (held?.kind === "edit") {
      setBoxes(replaced(held.index, held.box));
    }
  };

  /** A tap on the given boxes, which are the ones before any gesture. */
  const tap = (held: readonly NormalizedBox[], point: Point) => {
    const mine = boxAt(held, point);
    if (mine !== undefined) {
      setSelected(mine === selected ? undefined : mine);
      return;
    }
    const theirs = boxAt(reference, point);
    if (theirs === undefined) {
      setSelected(undefined);
      return;
    }
    setBoxes([...held, reference[theirs]]);
    setSelected(held.length);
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
      abandon(gesture);
      pinch.current ??= {
        view,
        mid: onStage(midpoint(...pair)),
        spread: Math.max(distance(...pair), 1),
      };
      return;
    }
    const from = onPicture(client);
    const size = sheetSize();
    if (!from || !size) {
      return;
    }
    const start = { pointerId: event.pointerId, down: client, from };
    const box = selected === undefined ? undefined : boxes[selected];
    const hold = box && holdOn(box, from, size);
    setGesture(
      selected !== undefined && box && hold
        ? { ...start, kind: "edit", hold, index: selected, box }
        : { ...start, kind: "draw", to: from },
    );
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
    if (gesture?.pointerId !== event.pointerId || !to) {
      return;
    }
    if (gesture.kind === "draw") {
      setGesture({ ...gesture, to });
      return;
    }
    const { hold, index, box, from } = gesture;
    setBoxes(
      replaced(
        index,
        hold.kind === "move"
          ? slideBox(box, { x: to.x - from.x, y: to.y - from.y })
          : boxBetween(hold.anchor, {
              x: to.x + hold.offset.x,
              y: to.y + hold.offset.y,
            }),
      ),
    );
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
    if (release(event) || gesture?.pointerId !== event.pointerId) {
      return;
    }
    setGesture(undefined);
    const client = { x: event.clientX, y: event.clientY };
    const before =
      gesture.kind === "edit" ? replaced(gesture.index, gesture.box) : boxes;
    if (distance(client, gesture.down) < EDITOR_TAP_SLOP_PX) {
      setBoxes(before);
      tap(before, onPicture(client) ?? gesture.from);
      return;
    }
    if (gesture.kind === "edit") {
      // A corner dragged onto its opposite leaves nothing worth keeping.
      if (!bigEnough(boxes[gesture.index])) {
        setBoxes(before);
      }
      return;
    }
    const box = boxBetween(gesture.from, onPicture(client) ?? gesture.to);
    if (bigEnough(box)) {
      setBoxes([...boxes, box]);
      setSelected(boxes.length);
    }
  };

  const handleCancel = (event: PointerEvent<HTMLDivElement>) => {
    release(event);
    if (gesture?.pointerId === event.pointerId) {
      abandon(gesture);
    }
  };

  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    const at = onStage({ x: event.clientX, y: event.clientY });
    const factor =
      event.deltaY < 0 ? EDITOR_WHEEL_ZOOM_STEP : 1 / EDITOR_WHEEL_ZOOM_STEP;
    setView(moveView(view, at, at, view.scale * factor, stageSize()));
  };

  const held = selected === undefined ? undefined : boxes[selected];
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
        {/* Zoomed by its size and not by a transform, so an outline stays
            the weight it was given instead of being magnified with the
            picture. */}
        <div
          className="absolute flex items-center justify-center"
          style={{
            left: view.x,
            top: view.y,
            width: `${view.scale * 100}%`,
            height: `${view.scale * 100}%`,
          }}
        >
          <div
            ref={sheetRef}
            className="relative"
            style={{
              aspectRatio: aspect,
              // As large as fits the stage on both axes at the picture's shape.
              width: `calc(min(100cqw, calc(100cqh * ${aspect})) * ${view.scale})`,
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
                className="border-dashed border-white/60"
              />
            ))}
            {boxes.map((box, index) => (
              <BoxOutline
                key={index}
                box={box}
                className={
                  index === selected
                    ? "border-hud-amber bg-hud-amber/15"
                    : "border-hud-amber/70"
                }
              />
            ))}
            {held &&
              [
                [held.xmin, held.ymin],
                [held.xmax, held.ymin],
                [held.xmin, held.ymax],
                [held.xmax, held.ymax],
              ].map(([x, y], index) => (
                <span
                  key={index}
                  data-testid="box-editor-handle"
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 bg-hud-amber"
                  style={{
                    left: `${x * 100}%`,
                    top: `${y * 100}%`,
                    width: EDITOR_HANDLE_PX,
                    height: EDITOR_HANDLE_PX,
                  }}
                />
              ))}
            {gesture?.kind === "draw" && (
              <BoxOutline
                box={boxBetween(gesture.from, gesture.to)}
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
            data-testid="box-editor-delete"
            disabled={saving || held === undefined}
            onClick={() => {
              setBoxes(boxes.filter((_, index) => index !== selected));
              setSelected(undefined);
            }}
            className={`${button} border-white/25 text-white/90`}
          >
            <Trash2 className="h-5 w-5 shrink-0" strokeWidth={2.5} />
            DELETE
          </button>
          <button
            type="button"
            data-testid="box-editor-save"
            disabled={
              saving || (boxes.length === 0 && emptySaveLabel === undefined)
            }
            onClick={() => onSave(boxes)}
            className={`${button} border-hud-amber bg-hud-amber text-surface`}
          >
            <Check className="h-5 w-5 shrink-0" strokeWidth={2.5} />
            {boxes.length === 0 ? (emptySaveLabel ?? saveLabel) : saveLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
