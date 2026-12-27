import { useEffect, useRef, useState } from "react";
import { ImageOff, Trash2, Undo2, X } from "lucide-react";
import { firstBy } from "remeda";
import {
  AnnotationBoxes,
  useProjectAnnotation,
} from "@/components/AnnotationBoxes";
import type { ProjectImage, RoboflowUploader } from "@/lib/roboflowUpload";
import { SWIPE_MIN_PX } from "./consts";

export * from "./consts";

type ProjectReviewProps = {
  images: readonly ProjectImage[];
  /** Which of them is on screen. */
  index: number;
  /** How many the project holds, when Roboflow says. */
  total?: number;
  /** The ids marked to be deleted. */
  marked: ReadonlySet<string>;
  /** Whether a delete is out, which holds the buttons until it ends. */
  sending: boolean;
  /** Asks Roboflow what is annotated on an image, to draw its boxes. */
  readImage?: RoboflowUploader["readProjectImage"];
  onIndex: (index: number) => void;
  onToggle: (id: string) => void;
  onDeleteMarked: () => void;
  onClose: () => void;
};

/**
 * One project image at a time, as large as the screen allows, with its boxes
 * and how small the smallest is, for going through a dataset quickly: swipe to turn, tap REMOVE to mark
 * the one in view and move on. Nothing is deleted until the marked ones are
 * sent together, so a slip costs a tap back and not an image.
 */
export const ProjectReview = ({
  images,
  index,
  total,
  marked,
  sending,
  readImage,
  onIndex,
  onToggle,
  onDeleteMarked,
  onClose,
}: ProjectReviewProps) => {
  const image = images.at(index);
  const annotation = useProjectAnnotation(image?.id, readImage);
  // The smallest box by area: the vehicle with the least detail to learn from.
  const smallest = firstBy(
    annotation?.boxes ?? [],
    (box) => (box.xmax - box.xmin) * (box.ymax - box.ymin),
  );
  const next = images.at(index + 1);
  const down = useRef<{ id: number; x: number }>(undefined);
  // The full picture that would not load, which falls back to the small one.
  const [broken, setBroken] = useState<string>();

  // The next full picture is fetched while this one is looked at, so a swipe
  // lands on something already decoded.
  const ahead = next?.original;
  useEffect(() => {
    if (ahead) {
      new Image().src = ahead;
    }
  }, [ahead]);

  if (!image) {
    return null;
  }
  const turn = (by: number) => {
    const to = index + by;
    if (to >= 0 && to < images.length) {
      onIndex(to);
    }
  };
  const on = marked.has(image.id);
  const src =
    image.original && broken !== image.original
      ? image.original
      : image.thumbnail;

  return (
    <div
      data-testid="project-review"
      className="fixed inset-0 z-[60] flex flex-col bg-surface"
    >
      <div className="flex items-center gap-4 px-4 pb-3 pt-[max(1rem,env(safe-area-inset-top))]">
        <button
          type="button"
          data-testid="review-close"
          onClick={onClose}
          className="flex min-h-14 items-center gap-2 rounded-xl border border-white/25 px-4 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
        >
          <X className="h-5 w-5 shrink-0" strokeWidth={2.5} />
          DONE
        </button>
        <span
          data-testid="review-position"
          className="shrink-0 whitespace-nowrap text-base font-semibold tabular-nums tracking-[0.14em] text-white/70"
        >
          {index + 1} / {total ?? images.length}
        </span>
        <span className="min-w-0 flex-1 truncate text-right text-sm font-semibold uppercase tracking-[0.14em] text-white/45">
          {image.split ?? ""}
        </span>
        {marked.size > 0 && (
          <button
            type="button"
            data-testid="review-delete-marked"
            disabled={sending}
            onClick={onDeleteMarked}
            className="flex min-h-14 shrink-0 items-center gap-2 rounded-xl bg-red-600 px-4 text-base font-bold tabular-nums tracking-[0.1em] text-white transition active:scale-[0.97] disabled:opacity-40 motion-reduce:transition-none"
          >
            <Trash2 className="h-5 w-5 shrink-0" strokeWidth={2.5} />
            DELETE {marked.size}
          </button>
        )}
      </div>

      {/* The mark button sits under the picture in portrait and beside it in
          landscape, where height is what the picture is short of. */}
      <div className="flex min-h-0 flex-1 flex-col landscape:flex-row">
        <div
          data-testid="review-stage"
          className="relative min-h-0 flex-1 touch-none select-none"
          onPointerDown={(event) => {
            down.current = { id: event.pointerId, x: event.clientX };
          }}
          onPointerUp={(event) => {
            const start = down.current;
            down.current = undefined;
            if (!start || start.id !== event.pointerId) {
              return;
            }
            const moved = event.clientX - start.x;
            if (Math.abs(moved) >= SWIPE_MIN_PX) {
              turn(moved < 0 ? 1 : -1);
            }
          }}
          onPointerCancel={() => {
            down.current = undefined;
          }}
        >
          {src ? (
            <img
              // Keyed by image, so each one arrives rather than morphing.
              key={image.id}
              src={src}
              alt=""
              draggable={false}
              data-testid="review-picture"
              onError={() => setBroken(image.original)}
              className="absolute inset-0 h-full w-full animate-swap-in object-contain motion-reduce:animate-none"
            />
          ) : (
            <span className="absolute inset-0 flex items-center justify-center text-white/30">
              <ImageOff className="h-10 w-10" strokeWidth={2} />
            </span>
          )}
          {src && <AnnotationBoxes annotation={annotation} />}
          {annotation && smallest && (
            <span
              data-testid="review-detail"
              className="pointer-events-none absolute inset-x-0 top-0 bg-surface/70 px-4 py-2 text-center text-sm font-semibold tabular-nums tracking-[0.1em] text-white/90"
            >
              {annotation.width} × {annotation.height} · SMALLEST BOX{" "}
              {Math.round(smallest.xmax - smallest.xmin)} ×{" "}
              {Math.round(smallest.ymax - smallest.ymin)}
            </span>
          )}
          {on && (
            <span
              data-testid="review-marked"
              className="pointer-events-none absolute inset-0 flex items-center justify-center border-4 border-red-600 bg-red-600/25"
            >
              <Trash2 className="h-20 w-20 text-white" strokeWidth={2} />
            </span>
          )}
        </div>

        <div className="px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 landscape:w-44 landscape:shrink-0 landscape:pl-3 landscape:pr-[max(1rem,env(safe-area-inset-right))] landscape:pt-0">
          <button
            type="button"
            data-testid="review-toggle"
            aria-pressed={on}
            onClick={() => {
              onToggle(image.id);
              // Marking moves on, since the next thing wanted is the next image;
              // taking a mark back stays, to look at what was nearly lost.
              if (!on) {
                turn(1);
              }
            }}
            className={`flex min-h-20 w-full items-center justify-center gap-3 rounded-xl border-2 landscape:h-full landscape:flex-col text-xl font-bold tracking-[0.14em] transition active:scale-[0.98] motion-reduce:transition-none ${
              on
                ? "border-white/40 text-white"
                : "border-red-600 bg-red-600/15 text-red-500"
            }`}
          >
            {on ? (
              <Undo2 className="h-7 w-7 shrink-0" strokeWidth={2.5} />
            ) : (
              <Trash2 className="h-7 w-7 shrink-0" strokeWidth={2.5} />
            )}
            {on ? "KEEP" : "REMOVE"}
          </button>
        </div>
      </div>
    </div>
  );
};
