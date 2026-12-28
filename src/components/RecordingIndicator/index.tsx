import type { RecorderStatus } from "@/lib/driveRecorder";

type RecordingIndicatorProps = {
  status: RecorderStatus;
  /** Opens the recording screen, where the video is watched and saved. */
  onOpen: () => void;
};

/**
 * The status-bar pill that says whether the drive is being recorded, and the
 * way from the glass to the video: tapping it opens the recording screen. It
 * also speaks up when recording is switched on and not happening, since a
 * dashcam that has quietly stopped is the failure nobody finds until they need
 * the video. Static on purpose: the idle screen does not animate.
 */
export const RecordingIndicator = ({
  status,
  onOpen,
}: RecordingIndicatorProps) => {
  const failed = status === "failed" || status === "unsupported";
  if (status !== "recording" && !failed) {
    return null;
  }
  return (
    // The padding is the touch target: the pill alone is far too small to hit
    // from across a cabin. The status bar passes touches through, so this has
    // to opt back in.
    <button
      type="button"
      data-testid="recording-indicator"
      onClick={onOpen}
      className="pointer-events-auto -my-3 flex min-h-12 items-center px-3"
    >
      <span
        className={`flex items-center gap-2 whitespace-nowrap rounded-full border px-3 py-0.5 text-[13px] font-semibold tracking-[0.22em] ${
          failed
            ? "border-white/35 text-white/70 scene-light:border-black/35 scene-light:text-black/70"
            : "border-hud-amber/45 text-hud-amber scene-light:border-hud-amber-deep/45 scene-light:text-hud-amber-deep"
        }`}
      >
        {!failed && <span className="h-2 w-2 rounded-full bg-current" />}
        {failed ? "NOT RECORDING" : "REC"}
      </span>
    </button>
  );
};
