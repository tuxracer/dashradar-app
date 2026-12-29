import { useRef, useState } from "react";
import { ChevronRight, Trash2, X, ZoomIn } from "lucide-react";
import {
  DetectionCrop,
  detectionCrop,
  SWIPE_MIN_PX,
} from "@/components/ProjectReview";
import type { ProjectAnnotation } from "@/lib/roboflowUpload";
import { CLOSE_UP_TEXT, MODEL_SEES_TEXT } from "./consts";
import { useArrowKeys } from "@/utils/useArrowKeys";
import { useEscapeKey } from "@/utils/useEscapeKey";

export * from "./consts";

/**
 * Each box on a picture as its own region at the size the model gets it,
 * leaving out any with no area.
 */
export const closeUpsOf = (annotation: ProjectAnnotation) =>
  annotation.boxes.flatMap((box) => {
    const boxes = [box];
    const crop = detectionCrop({ ...annotation, boxes });
    return crop ? [{ crop, boxes }] : [];
  });

type CloseUpButtonProps = {
  /** Whether the row is crowded, which leaves room for the icon alone in portrait. */
  compact: boolean;
  onClick: () => void;
};

/** The button on an opened picture's row of actions that opens its close-up. */
export const CloseUpButton = ({ compact, onClick }: CloseUpButtonProps) => (
  <button
    type="button"
    data-testid="close-up-open"
    onClick={onClick}
    className="flex min-h-14 min-w-14 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-white/40 text-base font-bold tracking-[0.14em] text-white transition active:scale-[0.97] motion-reduce:transition-none"
  >
    <ZoomIn className="h-5 w-5 shrink-0" strokeWidth={2.5} />
    <span className={compact ? "hidden landscape:inline" : ""}>
      {CLOSE_UP_TEXT}
    </span>
  </button>
);

type BoxCloseUpProps = {
  /**
   * The full picture, once there is an address for it. Never a thumbnail,
   * which holds fewer pixels than the model was given.
   */
  src?: string;
  /** What is boxed on it, once that is known. */
  annotation?: ProjectAnnotation;
  /** A swipe past this picture's last box, or back past its first. */
  onTurn?: (by: 1 | -1) => void;
  /** Starts on the last box, for a picture reached by swiping back. */
  fromEnd?: boolean;
  /** Asks to delete the picture, which the caller confirms first. */
  onRemove?: () => void;
  /** Whether a request is out, which holds the delete button until it ends. */
  sending?: boolean;
  onClose: () => void;
};

/**
 * One box of a picture filling the screen, at the pixels the model gets of
 * it, for judging how much detail there is to detect or to learn from. A
 * swipe turns to the picture's next box, and past its last to the next
 * picture's. Keyed by picture where it is used, so each starts afresh.
 */
export const BoxCloseUp = ({
  src,
  annotation,
  onTurn,
  fromEnd = false,
  onRemove,
  sending = false,
  onClose,
}: BoxCloseUpProps) => {
  const closeUps = annotation ? closeUpsOf(annotation) : [];
  // Counted back from the end while negative: the boxes may not be known yet
  // when a picture is opened on its last one.
  const [index, setIndex] = useState(fromEnd ? -1 : 0);
  const count = Math.max(closeUps.length, 1);
  const at = ((index % count) + count) % count;
  const shown = closeUps.at(at);
  const down = useRef<{ id: number; x: number }>(undefined);
  const turn = (by: 1 | -1) => {
    if (at + by >= 0 && at + by < closeUps.length) {
      setIndex(at + by);
    } else {
      onTurn?.(by);
    }
  };
  useArrowKeys(turn);
  useEscapeKey(onClose);
  return (
    <div
      data-testid="close-up"
      className="fixed inset-0 z-[60] flex flex-col bg-surface"
    >
      <div className="flex items-center gap-4 px-4 pb-3 pt-[max(1rem,env(safe-area-inset-top))] landscape:pr-[max(1rem,env(safe-area-inset-right))]">
        <button
          type="button"
          data-testid="close-up-done"
          onClick={onClose}
          className="flex min-h-14 shrink-0 items-center gap-2 rounded-xl border border-white/25 px-4 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
        >
          <X className="h-5 w-5 shrink-0" strokeWidth={2.5} />
          DONE
        </button>
        <span
          data-testid="close-up-detail"
          className="min-w-0 flex-1 truncate text-base font-semibold tabular-nums tracking-[0.1em] text-white/90"
        >
          {shown &&
            `${MODEL_SEES_TEXT} ${shown.crop.width} × ${shown.crop.height}`}
        </span>
        {onRemove && (
          <button
            type="button"
            data-testid="close-up-remove"
            disabled={sending}
            onClick={onRemove}
            className="flex min-h-14 min-w-14 shrink-0 items-center justify-center rounded-xl border border-red-500/70 text-red-500 transition active:scale-[0.97] disabled:opacity-40 motion-reduce:transition-none"
          >
            <Trash2 className="h-5 w-5 shrink-0" strokeWidth={2.5} />
          </button>
        )}
        {closeUps.length > 1 && (
          <button
            type="button"
            data-testid="close-up-next"
            onClick={() => setIndex(at + 1)}
            className="flex min-h-14 shrink-0 items-center gap-2 rounded-xl border border-hud-amber px-4 text-base font-bold tabular-nums tracking-[0.12em] text-hud-amber transition active:scale-[0.97] motion-reduce:transition-none"
          >
            {at + 1} / {closeUps.length}
            <ChevronRight className="h-5 w-5 shrink-0" strokeWidth={2.5} />
          </button>
        )}
      </div>
      <div
        data-testid="close-up-stage"
        className="relative mb-[max(1rem,env(safe-area-inset-bottom))] min-h-0 flex-1 touch-none select-none"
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
        {src && shown && (
          // Keyed by box, so each one arrives rather than morphing.
          <DetectionCrop key={at} src={src} {...shown} />
        )}
      </div>
    </div>
  );
};
