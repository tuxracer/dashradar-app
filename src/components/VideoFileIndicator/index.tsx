import { X } from "lucide-react";

type VideoFileIndicatorProps = {
  /** Goes back to scanning the camera. */
  onClear: () => void;
};

/**
 * The status-bar pill shown while a video file is being scanned instead of
 * the camera. It is both the notice and the way back: a clip can be dropped
 * on the app with no settings open, so the way out has to be on the glass
 * too, and a detector quietly reading canned footage must never look like
 * one reading the road.
 */
export const VideoFileIndicator = ({ onClear }: VideoFileIndicatorProps) => (
  // The padding is the touch target, and the status bar passes touches
  // through, so this has to opt back in.
  <button
    type="button"
    data-testid="video-file-indicator"
    onClick={onClear}
    className="pointer-events-auto -my-3 flex min-h-12 items-center px-3"
  >
    <span className="flex items-center gap-2 whitespace-nowrap rounded-full border border-hud-amber/45 px-3 py-0.5 text-[13px] font-semibold tracking-[0.22em] text-hud-amber scene-light:border-hud-amber-deep/45 scene-light:text-hud-amber-deep">
      VIDEO
      <X className="h-3.5 w-3.5 shrink-0" strokeWidth={3} />
    </span>
  </button>
);
