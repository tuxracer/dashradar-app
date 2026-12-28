import { useEffect, useState } from "react";
import { ChevronLeft, Download, Trash2 } from "lucide-react";
import { recordingAmount, recordingStarted } from "@/lib/driveRecorder";
import type { RecordedSegment } from "@/lib/recordingStore";
import { clipDeleteConfirm } from "./consts";

export * from "./consts";

type ClipPlayerProps = {
  clip: RecordedSegment;
  /** Reads the clip's video off the device. */
  read: (id: number) => Promise<Blob | undefined>;
  /** Downloads the clip, resolving to how many files that was. */
  save: (id: number) => Promise<number>;
  /** Deletes the clip from the device. */
  erase: (id: number) => Promise<void>;
  /** Called once the clip is gone, in place of onClose. */
  onErased: () => void;
  onClose: () => void;
};

/**
 * Plays one kept clip full screen, so finding the moment that matters does not
 * mean downloading everything and hunting through a files app. Saving is one
 * button from here, and the screen says where the file went. Deleting is the
 * other, behind a confirm.
 */
export const ClipPlayer = ({
  clip,
  read,
  save,
  erase,
  onErased,
  onClose,
}: ClipPlayerProps) => {
  // undefined while the video is being read, null once it turns out to be gone.
  const [src, setSrc] = useState<string | null>();
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let url: string | undefined;
    read(clip.id).then(
      (video) => {
        if (cancelled) {
          return;
        }
        if (!video) {
          setSrc(null);
          return;
        }
        url = URL.createObjectURL(video);
        setSrc(url);
      },
      () => {
        if (!cancelled) {
          setSrc(null);
        }
      },
    );
    return () => {
      cancelled = true;
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [clip.id, read]);

  // On the capture phase and consuming the event, because the settings panel's
  // own handler would otherwise close the screen under this one as well.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-surface">
      <div className="flex items-center gap-4 px-6 pb-3 pt-[max(1rem,env(safe-area-inset-top))]">
        <button
          type="button"
          data-testid="clip-back"
          onClick={onClose}
          className="flex min-h-14 items-center gap-1 rounded-xl border border-white/25 pl-4 pr-6 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
        >
          <ChevronLeft className="h-5 w-5 shrink-0" strokeWidth={2} />
          BACK
        </button>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-lg font-semibold tracking-[0.06em] text-white/90">
            {recordingStarted(clip)}
          </span>
          <span
            data-testid="clip-notice"
            className={`truncate text-sm font-medium ${saved ? "text-hud-amber" : "text-white/45"}`}
          >
            {saved
              ? "Saved to your Downloads folder."
              : recordingAmount(clip.durationMs, clip.bytes)}
          </span>
        </span>
        <button
          type="button"
          data-testid="clip-delete"
          aria-label="Delete"
          onClick={() => {
            if (!window.confirm(clipDeleteConfirm(clip))) {
              return;
            }
            // A failed delete leaves the video on screen, still kept.
            void erase(clip.id).then(onErased, () => undefined);
          }}
          className="flex min-h-14 min-w-14 items-center justify-center gap-2 rounded-xl border border-white/25 px-4 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none sm:px-6"
        >
          <Trash2 className="h-5 w-5 shrink-0" strokeWidth={2} />
          {/* The label would crowd the clip's name off a portrait phone. */}
          <span className="hidden sm:inline">DELETE</span>
        </button>
        <button
          type="button"
          data-testid="clip-save"
          disabled={!src}
          onClick={() => {
            void save(clip.id).then(
              (count) => setSaved(count > 0),
              () => undefined,
            );
          }}
          className="flex min-h-14 items-center gap-2 rounded-xl bg-hud-amber px-6 text-base font-semibold tracking-[0.12em] text-surface transition active:scale-[0.97] disabled:opacity-30 motion-reduce:transition-none"
        >
          <Download className="h-5 w-5 shrink-0" strokeWidth={2} />
          SAVE
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center pb-[env(safe-area-inset-bottom)]">
        {src && (
          <video
            data-testid="clip-video"
            src={src}
            controls
            autoPlay
            playsInline
            className="h-full w-full animate-swap-in object-contain motion-reduce:animate-none"
          />
        )}
        {src === null && (
          <p className="text-base font-semibold tracking-[0.06em] text-white/60">
            This video is no longer kept.
          </p>
        )}
      </div>
    </div>
  );
};
