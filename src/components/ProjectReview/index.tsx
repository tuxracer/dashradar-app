import { useEffect, useRef, useState } from "react";
import { Check, ImageOff, Trash2, X } from "lucide-react";
import { firstBy } from "remeda";
import { useProjectAnnotation } from "@/components/AnnotationBoxes";
import type {
  ProjectAnnotation,
  ProjectImage,
  RoboflowUploader,
} from "@/lib/roboflowUpload";
import { INPUT_SIZE } from "@/workers/detection/consts";
import { SWIPE_MIN_PX } from "./consts";
import { useArrowKeys } from "@/utils/useArrowKeys";
import { useEscapeKey } from "@/utils/useEscapeKey";

export * from "./consts";

/** A region of a picture, and the size the model gets it at. */
type Crop = {
  /** The region, in the pixels the annotation was written in. */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  /** The size of the picture those pixels belong to. */
  of: { width: number; height: number };
  /** The region's size once the picture is stretched to the model's input. */
  width: number;
  height: number;
};

/**
 * The smallest region holding every box annotated on a picture, or undefined
 * if nothing with any area is boxed. Its size is given as the model sees it:
 * Roboflow stretches every picture to the model's square input for training,
 * so a box keeps only its share of those pixels however large the upload was.
 */
export const detectionCrop = ({
  width,
  height,
  boxes,
}: ProjectAnnotation): Crop | undefined => {
  if (boxes.length === 0 || width <= 0 || height <= 0) {
    return undefined;
  }
  const within = (value: number, extent: number) =>
    Math.min(Math.max(value, 0), extent);
  const sx = within(Math.min(...boxes.map((box) => box.xmin)), width);
  const sy = within(Math.min(...boxes.map((box) => box.ymin)), height);
  const sw = within(Math.max(...boxes.map((box) => box.xmax)), width) - sx;
  const sh = within(Math.max(...boxes.map((box) => box.ymax)), height) - sy;
  return sw > 0 && sh > 0
    ? {
        sx,
        sy,
        sw,
        sh,
        of: { width, height },
        width: Math.max(1, Math.round((sw * INPUT_SIZE) / width)),
        height: Math.max(1, Math.round((sh * INPUT_SIZE) / height)),
      }
    : undefined;
};

/**
 * The box with the least area on a picture, as the size the model gets it at:
 * the vehicle with the least detail to learn from. Undefined with none boxed.
 */
export const smallestSeen = (
  annotation: ProjectAnnotation,
): Pick<Crop, "width" | "height"> | undefined => {
  const smallest = firstBy(
    annotation.boxes,
    (box) => (box.xmax - box.xmin) * (box.ymax - box.ymin),
  );
  return smallest && detectionCrop({ ...annotation, boxes: [smallest] });
};

type DetectionCropProps = {
  src: string;
  crop: Crop;
  /** Every box on the picture, outlined when there is more than one. */
  boxes: ProjectAnnotation["boxes"];
};

/**
 * What is boxed on a picture, filling the stage, drawn at the number of
 * pixels the model gets of it and scaled up without smoothing: the blocks on
 * screen are the detail there is to learn from, not an artifact to fix.
 */
export const DetectionCrop = ({ src, crop, boxes }: DetectionCropProps) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { sx, sy, sw, sh, width, height } = crop;
  const { width: fullWidth, height: fullHeight } = crop.of;
  useEffect(() => {
    let cancelled = false;
    const picture = new Image();
    picture.onload = () => {
      const context = cancelled ? null : canvas.current?.getContext("2d");
      if (!context) {
        return;
      }
      // The picture served may not be the size the boxes were written in.
      const kx = picture.naturalWidth / fullWidth;
      const ky = picture.naturalHeight / fullHeight;
      context.imageSmoothingQuality = "high";
      context.drawImage(
        picture,
        sx * kx,
        sy * ky,
        sw * kx,
        sh * ky,
        0,
        0,
        width,
        height,
      );
    };
    picture.src = src;
    return () => {
      cancelled = true;
    };
  }, [src, sx, sy, sw, sh, width, height, fullWidth, fullHeight]);
  // The same squeeze the canvas applies: source pixels to the model's.
  const kx = width / sw;
  const ky = height / sh;
  return (
    <>
      <canvas
        ref={canvas}
        data-testid="review-crop"
        width={width}
        height={height}
        className="absolute inset-0 h-full w-full animate-swap-in object-contain [image-rendering:pixelated] motion-reduce:animate-none"
      />
      {/* One box is the whole view, so it needs no outline. Several share a
          view, and the outlines say which pixels belong to which. The SVG is
          in the canvas's own pixels, so it letterboxes exactly as it does. */}
      {boxes.length > 1 && (
        <svg
          data-testid="review-boxes"
          viewBox={`0 0 ${width} ${height}`}
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          {boxes.map((box, index) => (
            <rect
              // Boxes have no identity beyond their place in the list.
              key={index}
              x={(box.xmin - sx) * kx}
              y={(box.ymin - sy) * ky}
              width={(box.xmax - box.xmin) * kx}
              height={(box.ymax - box.ymin) * ky}
              fill="none"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              className="stroke-hud-amber"
            />
          ))}
        </svg>
      )}
    </>
  );
};

type ProjectReviewProps = {
  images: readonly ProjectImage[];
  /** Which of them is on screen. */
  index: number;
  /** How many the project holds, when Roboflow says. */
  total?: number;
  /** Whether a delete is out, which holds the buttons until it ends. */
  sending: boolean;
  /** Asks Roboflow what is annotated on an image, to draw its boxes. */
  readImage?: RoboflowUploader["readProjectImage"];
  onIndex: (index: number) => void;
  /** Asks to delete an image, which the caller confirms first. */
  onRemove: (id: string) => void;
  /** Records an image as reviewed and worth keeping, which takes it off the list. */
  onKeep: (id: string) => void;
  onClose: () => void;
};

/**
 * One annotated project image at a time, cut down to what is boxed on it and
 * shown at the resolution the model trains on, for going through a dataset
 * quickly: swipe to turn, tap REMOVE to delete the one in view or KEEP to
 * record it as reviewed. Either way the next one takes its place.
 */
export const ProjectReview = ({
  images,
  index,
  total,
  sending,
  readImage,
  onIndex,
  onRemove,
  onKeep,
  onClose,
}: ProjectReviewProps) => {
  const image = images.at(index);
  const annotation = useProjectAnnotation(image?.id, readImage);
  const crop = annotation ? detectionCrop(annotation) : undefined;
  const seen = annotation ? smallestSeen(annotation) : undefined;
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

  const turn = (by: number) => {
    const to = index + by;
    if (to >= 0 && to < images.length) {
      onIndex(to);
    }
  };
  useArrowKeys(turn);
  useEscapeKey(onClose);
  if (!image) {
    return null;
  }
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
      </div>

      {/* The remove button sits under the picture in portrait and beside it in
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
          {/* Nothing until Roboflow has said what is boxed: the whole picture
              first and the crop a moment later would jump on every swipe. */}
          {src && crop && (
            <DetectionCrop
              key={image.id}
              src={src}
              crop={crop}
              boxes={annotation?.boxes ?? []}
            />
          )}
          {src && annotation !== undefined && !crop && (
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
          )}
          {!src && (
            <span className="absolute inset-0 flex items-center justify-center text-white/30">
              <ImageOff className="h-10 w-10" strokeWidth={2} />
            </span>
          )}
          {annotation && seen && (
            <span
              data-testid="review-detail"
              className="pointer-events-none absolute inset-x-0 top-0 bg-surface/70 px-4 py-2 text-center text-sm font-semibold tabular-nums tracking-[0.1em] text-white/90"
            >
              SOURCE {annotation.width} × {annotation.height} · MODEL SEES{" "}
              {seen.width} × {seen.height}
              {annotation.boxes.length > 1 ? " (SMALLEST)" : ""}
            </span>
          )}
        </div>

        <div className="flex gap-3 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 landscape:w-44 landscape:shrink-0 landscape:flex-col landscape:pl-3 landscape:pr-[max(1rem,env(safe-area-inset-right))] landscape:pt-0">
          <button
            type="button"
            data-testid="review-keep"
            disabled={sending}
            onClick={() => onKeep(image.id)}
            className="flex min-h-20 w-full items-center justify-center gap-3 rounded-xl border-2 border-hud-amber bg-hud-amber/15 text-xl font-bold tracking-[0.14em] text-hud-amber transition active:scale-[0.98] disabled:opacity-40 motion-reduce:transition-none landscape:h-full landscape:flex-col"
          >
            <Check className="h-7 w-7 shrink-0" strokeWidth={2.5} />
            KEEP
          </button>
          <button
            type="button"
            data-testid="review-remove"
            disabled={sending}
            onClick={() => onRemove(image.id)}
            className="flex min-h-20 w-full items-center justify-center gap-3 rounded-xl border-2 border-red-600 bg-red-600/15 text-xl font-bold tracking-[0.14em] text-red-500 transition active:scale-[0.98] disabled:opacity-40 motion-reduce:transition-none landscape:h-full landscape:flex-col"
          >
            <Trash2 className="h-7 w-7 shrink-0" strokeWidth={2.5} />
            REMOVE
          </button>
        </div>
      </div>
    </div>
  );
};
