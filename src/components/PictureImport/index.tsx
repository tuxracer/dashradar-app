import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { Check, ChevronLeft, PenLine } from "lucide-react";
import { clamp } from "remeda";
import { BoxEditor } from "@/components/BoxEditor";
import { useSampleUpload } from "@/context/SampleUploadContext";
import { useSettings } from "@/context/SettingsContext";
import { resolveModels } from "@/lib/detectionModels";
import { drawPatchWave } from "@/lib/patchWave";
import { scanPicture } from "@/lib/pictureScan";
import type { UploadFailure } from "@/lib/roboflowUpload";
import type { NormalizedBox } from "@/types";
import { prefersReducedMotion } from "@/utils/prefersReducedMotion";
import { INPUT_SIZE } from "@/workers/detection/consts";
import {
  IMPORT_FAILURE_HINT,
  IMPORT_FOUND_HINT,
  IMPORT_NONE_HINT,
  IMPORT_SCAN_FALLBACK_MS,
  IMPORT_SCAN_MS_KEY,
  IMPORT_FRAME_HINT,
  IMPORT_HINT,
  IMPORT_SCANNING_TEXT,
  IMPORT_SQUARE_TOLERANCE,
} from "./consts";
import { useEscapeKey } from "@/utils/useEscapeKey";

export * from "./consts";

type Size = { width: number; height: number };

const BUTTON =
  "flex min-h-14 flex-1 items-center justify-center gap-2 rounded-xl border px-6 text-base font-bold tracking-[0.12em] transition active:scale-[0.97] motion-reduce:transition-none landscape:flex-none";

/** The column of words and buttons beside the picture, as the editor has it. */
const PANEL =
  "flex shrink-0 flex-col gap-3 px-6 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4 landscape:w-64 landscape:py-[max(1.25rem,env(safe-area-inset-top))] landscape:pl-5 landscape:pr-[max(1.25rem,env(safe-area-inset-right))]";

/**
 * How long the last picture scan took on this device, model load included,
 * or the fallback before there has been one. Kept across launches, since the
 * load is most of it and that does not change between sessions.
 */
export const readScanEstimate = (): number => {
  try {
    const stored = Number(window.localStorage.getItem(IMPORT_SCAN_MS_KEY));
    return Number.isFinite(stored) && stored > 0
      ? stored
      : IMPORT_SCAN_FALLBACK_MS;
  } catch {
    return IMPORT_SCAN_FALLBACK_MS;
  }
};

const writeScanEstimate = (durationMs: number) => {
  try {
    window.localStorage.setItem(IMPORT_SCAN_MS_KEY, String(durationMs));
  } catch {
    // Storage refused it; the next scan estimates from the old figure.
  }
};

/**
 * The second look's wave of tiles, crossing the picture once over the time
 * the scan is expected to take. It never repeats: a scan that runs long is
 * left with a clear picture, and the loop is parked once the wave is across.
 */
const ScanWave = ({ durationMs }: { durationMs: number }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context || prefersReducedMotion()) {
      return;
    }
    const startedAt = performance.now();
    let frameId: number | undefined = requestAnimationFrame(function step(
      now: number,
    ) {
      const progress = (now - startedAt) / durationMs;
      drawPatchWave(context, INPUT_SIZE, progress);
      frameId = progress < 1 ? requestAnimationFrame(step) : undefined;
    });
    return () => {
      if (frameId !== undefined) {
        cancelAnimationFrame(frameId);
      }
    };
  }, [durationMs]);
  return (
    <canvas
      ref={canvas}
      width={INPUT_SIZE}
      height={INPUT_SIZE}
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
};

/**
 * How far along a picture's long edge its square sits, from 0 at one end to 1
 * at the other, for the square to be centered on a point. `at` is that point
 * and `span` the square's edge, both as fractions of the long edge. Stopped
 * at the ends, so the square never leaves the picture.
 */
export const squareSlide = (at: number, span: number): number =>
  span >= 1 ? 0 : clamp((at - span / 2) / (1 - span), { min: 0, max: 1 });

/**
 * Cuts the chosen square out of a picture at its own resolution. A PNG, so
 * the pixels are not put through a JPEG encoder before the one the upload
 * applies.
 */
const cutSquare = async (
  file: Blob,
  { width, height }: Size,
  slide: number,
): Promise<Blob> => {
  const side = Math.min(width, height);
  const bitmap = await createImageBitmap(
    file,
    Math.round((width - side) * slide),
    Math.round((height - side) * slide),
    side,
    side,
  );
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  try {
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
    const cut = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/png");
    });
    if (!cut) {
      throw new Error("PNG encode failed");
    }
    return cut;
  } finally {
    bitmap.close();
    // WebKit reclaims a dropped canvas's backing store lazily.
    canvas.width = 0;
    canvas.height = 0;
  }
};

/** A picture as a data URL, which unlike an object URL has nothing to release. */
const useDataUrl = (picture: Blob): string | undefined => {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setUrl(reader.result);
      }
    };
    reader.readAsDataURL(picture);
    return () => {
      reader.onload = null;
      reader.abort();
    };
  }, [picture]);
  return url;
};

type SquarePickerProps = {
  picture: Blob;
  size: Size;
  onPick: (slide: number) => void;
  onCancel: () => void;
};

/**
 * The first step for a picture that is not square: the whole picture with the
 * one square of it that will be kept, everything else dimmed. The square is
 * the picture's full short edge, which is what a scan reads of a camera
 * frame, and a tap or drag slides it along the long edge.
 */
const SquarePicker = ({
  picture,
  size,
  onPick,
  onCancel,
}: SquarePickerProps) => {
  const url = useDataUrl(picture);
  const [slide, setSlide] = useState(0.5);
  useEscapeKey(onCancel);
  const wide = size.width >= size.height;
  const aspect = size.width / size.height;
  const span = wide ? 1 / aspect : aspect;
  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const at = wide
      ? (event.clientX - rect.left) / rect.width
      : (event.clientY - rect.top) / rect.height;
    if (Number.isFinite(at)) {
      setSlide(squareSlide(at, span));
    }
  };
  const offset = `${slide * (1 - span) * 100}%`;
  return (
    <div
      data-testid="picture-import-frame"
      className="fixed inset-0 flex animate-swap-in flex-col bg-surface motion-reduce:animate-none landscape:flex-row"
    >
      <div className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center bg-black [container-type:size]">
        <div
          data-testid="picture-import-frame-stage"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture?.(event.pointerId);
            follow(event);
          }}
          onPointerMove={(event) => {
            if (event.buttons > 0) {
              follow(event);
            }
          }}
          className="relative cursor-grab touch-none select-none overflow-hidden"
          style={{
            aspectRatio: aspect,
            width: `min(100cqw, calc(100cqh * ${aspect}))`,
          }}
        >
          {url && (
            <img
              src={url}
              alt=""
              draggable={false}
              className="pointer-events-none absolute inset-0 h-full w-full"
            />
          )}
          {/* The shadow is the dimming: one element, so the kept square is
              the only part of the picture left at full brightness. */}
          <span
            data-testid="picture-import-square"
            className="pointer-events-none absolute border-2 border-white shadow-[0_0_0_100vmax_rgb(0_0_0/0.7)]"
            style={
              wide
                ? { top: 0, bottom: 0, left: offset, width: `${span * 100}%` }
                : { left: 0, right: 0, top: offset, height: `${span * 100}%` }
            }
          />
        </div>
      </div>
      <div className={PANEL}>
        <span className="text-sm font-medium text-white/60 landscape:mb-auto">
          {IMPORT_FRAME_HINT}
        </span>
        <div className="flex gap-2 landscape:flex-col">
          <button
            type="button"
            data-testid="picture-import-frame-cancel"
            onClick={onCancel}
            className={`${BUTTON} border-white/25 text-white/90`}
          >
            <ChevronLeft className="h-5 w-5 shrink-0" strokeWidth={2} />
            CANCEL
          </button>
          <button
            type="button"
            data-testid="picture-import-frame-next"
            onClick={() => onPick(slide)}
            className={`${BUTTON} border-hud-amber bg-hud-amber text-surface`}
          >
            <Check className="h-5 w-5 shrink-0" strokeWidth={2.5} />
            USE SQUARE
          </button>
        </div>
      </div>
    </div>
  );
};

type PictureImportProps = {
  /** The picture to add, from a drop or the phone's own picker. */
  file: File;
  /** Called once it has uploaded, or was cancelled. */
  onClose: () => void;
  /** Test seam: defaults to running the selected model over the picture. */
  scan?: typeof scanPicture;
  /** Test seam: defaults to cutting the square on a canvas. */
  cut?: typeof cutSquare;
};

type SquareLabelerProps = Omit<PictureImportProps, "file" | "cut"> & {
  /** The square to label and send. */
  picture: Blob;
};

/**
 * The second step: the detector reads the square first, and whatever it
 * finds is drawn already, to be moved, resized or deleted like any other
 * box. Every box left is sent as a patrol vehicle, so one the detector got
 * wrong has to be deleted here. Upload sends it and closes; a failure stays
 * open to be tried again.
 */
const SquareLabeler = ({
  picture: file,
  onClose,
  scan = scanPicture,
}: SquareLabelerProps) => {
  const addPicture = useSampleUpload()?.addPicture;
  const { modelIds, confidenceThreshold } = useSettings();
  // What the detector found, once it has answered or been skipped. The
  // editor reads its starting boxes once, so it waits for this.
  const [found, setFound] = useState<readonly NormalizedBox[]>();
  // Read once per picture: a settings change mid-scan must not start another.
  const scanWith = useRef({ modelIds, confidenceThreshold, scan });
  const scanning = useRef<AbortController>(undefined);
  // Whether the detector's pass was cut short, so nothing is claimed of it.
  const [skipped, setSkipped] = useState(false);
  // Only while the scan is up: the drawing screen has its own.
  useEscapeKey(onClose, !found);
  const url = useDataUrl(file);
  // Read once, so the wave's length does not change under it.
  const [expectedMs] = useState(readScanEstimate);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<UploadFailure>();

  useEffect(() => {
    const abort = new AbortController();
    scanning.current = abort;
    const { current } = scanWith;
    const startedAt = performance.now();
    void current
      .scan(file, {
        model: resolveModels(current.modelIds)[0],
        confidenceThreshold: current.confidenceThreshold,
        signal: abort.signal,
      })
      .then((boxes) => {
        if (!abort.signal.aborted) {
          writeScanEstimate(performance.now() - startedAt);
          setFound(boxes);
        }
      });
    return () => {
      abort.abort();
    };
  }, [file]);

  const save = async (boxes: readonly NormalizedBox[]) => {
    if (!addPicture) {
      setFailure("rejected");
      return;
    }
    setSaving(true);
    const outcome = await addPicture(file, boxes);
    setSaving(false);
    if (outcome === "rated" || outcome === "requeued") {
      onClose();
    } else {
      setFailure(outcome);
    }
  };
  return (
    <>
      {!found && (
        <div
          data-testid="picture-import-scanning"
          className="fixed inset-0 flex animate-swap-in flex-col bg-surface motion-reduce:animate-none landscape:flex-row"
        >
          <div className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center bg-black [container-type:size]">
            <div className="relative aspect-square w-[min(100cqw,100cqh)]">
              {url && (
                <img
                  src={url}
                  alt=""
                  draggable={false}
                  className="absolute inset-0 h-full w-full"
                />
              )}
              <ScanWave durationMs={expectedMs} />
            </div>
          </div>
          <div className={PANEL}>
            <span className="text-2xl font-bold leading-tight tracking-[0.14em] text-hud-amber landscape:mb-auto">
              {IMPORT_SCANNING_TEXT}
            </span>
            <div className="flex gap-2 landscape:flex-col">
              <button
                type="button"
                data-testid="picture-import-cancel"
                onClick={onClose}
                className={`${BUTTON} border-white/25 text-white/90`}
              >
                <ChevronLeft className="h-5 w-5 shrink-0" strokeWidth={2} />
                CANCEL
              </button>
              <button
                type="button"
                data-testid="picture-import-skip"
                onClick={() => {
                  // Ends the scan's worker instead of leaving it to finish unseen.
                  scanning.current?.abort();
                  setFound([]);
                  setSkipped(true);
                }}
                className={`${BUTTON} border-white/25 text-white/90`}
              >
                <PenLine className="h-5 w-5 shrink-0" strokeWidth={2} />
                DRAW BY HAND
              </button>
            </div>
          </div>
        </div>
      )}
      {found && (
        <BoxEditor
          src={url}
          initial={found}
          hint={
            failure
              ? IMPORT_FAILURE_HINT[failure]
              : skipped
                ? IMPORT_HINT
                : found.length > 0
                  ? IMPORT_FOUND_HINT
                  : IMPORT_NONE_HINT
          }
          saveLabel="UPLOAD"
          emptySaveLabel="UPLOAD EMPTY"
          saving={saving}
          onSave={(boxes) => {
            void save(boxes);
          }}
          onCancel={onClose}
        />
      )}
    </>
  );
};

/**
 * Adds a picture that did not come from the camera to the Roboflow project,
 * in the shape a camera frame goes up in: one square. A picture that is not
 * square first asks which square of it to keep, and everything after that,
 * the detector's pass, the drawing and the upload, sees only that square, so
 * what is on the drawing screen is exactly what is sent.
 */
export const PictureImport = ({
  file,
  cut = cutSquare,
  ...rest
}: PictureImportProps) => {
  // The picture's size once it is known, or "unknown" if it cannot be read.
  const [size, setSize] = useState<Size | "unknown">();
  // The square to label: the file itself when it is square already.
  const [square, setSquare] = useState<Blob>();
  useEffect(() => {
    let cancelled = false;
    const measure = async (): Promise<Size> => {
      const bitmap = await createImageBitmap(file);
      const measured = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return measured;
    };
    void measure()
      .catch(() => "unknown" as const)
      .then((measured) => {
        if (!cancelled) {
          setSize(measured);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [file]);

  // A picture that cannot be measured goes on whole; the upload decides.
  const whole =
    size === "unknown" ||
    (size !== undefined &&
      Math.abs(size.width / size.height - 1) <= IMPORT_SQUARE_TOLERANCE);
  const picture = square ?? (whole ? file : undefined);
  return (
    // Above every other full-screen layer, the upload log included.
    <div
      data-testid="picture-import"
      className="fixed inset-0 z-[60] bg-surface"
    >
      {picture ? (
        <SquareLabeler picture={picture} {...rest} />
      ) : (
        size !== undefined &&
        size !== "unknown" && (
          <SquarePicker
            picture={file}
            size={size}
            onCancel={rest.onClose}
            onPick={(slide) => {
              // One that cannot be cut goes on whole, like one not measured.
              void cut(file, size, slide)
                .catch(() => file)
                .then(setSquare);
            }}
          />
        )
      )}
    </div>
  );
};
