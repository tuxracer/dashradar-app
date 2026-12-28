import type { RecorderStatus } from "@/lib/driveRecorder";

type RecordingIndicatorProps = {
  status: RecorderStatus;
};

/**
 * The status-bar pill that says whether the drive is being recorded. It also
 * speaks up when recording is switched on and not happening, since a dashcam
 * that has quietly stopped is the failure nobody finds until they need the
 * video. Static on purpose: the idle screen does not animate.
 */
export const RecordingIndicator = ({ status }: RecordingIndicatorProps) => {
  if (status === "recording") {
    return (
      <span
        data-testid="recording-indicator"
        className="pointer-events-none flex items-center gap-2 whitespace-nowrap rounded-full border border-hud-amber/45 px-3 py-0.5 text-[13px] font-semibold tracking-[0.22em] text-hud-amber scene-light:border-hud-amber-deep/45 scene-light:text-hud-amber-deep"
      >
        <span className="h-2 w-2 rounded-full bg-current" />
        REC
      </span>
    );
  }
  if (status === "failed" || status === "unsupported") {
    return (
      <span
        data-testid="recording-indicator"
        className="pointer-events-none whitespace-nowrap rounded-full border border-white/35 px-3 py-0.5 text-[13px] font-semibold tracking-[0.22em] text-white/70 scene-light:border-black/35 scene-light:text-black/70"
      >
        NOT RECORDING
      </span>
    );
  }
  return null;
};
