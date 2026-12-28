import { ChevronLeft } from "lucide-react";
import { ToggleRow } from "@/components/ToggleRow";
import {
  RECORDING_MINUTES_OPTIONS,
  useSettings,
} from "@/context/SettingsContext";

type RecordingScreenProps = {
  onClose: () => void;
};

/**
 * Full-screen home for the recording settings, opened from the settings panel.
 * The switch is the top row and the only one until it is on, so someone who
 * does not record is never shown choices that would do nothing.
 */
export const RecordingScreen = ({ onClose }: RecordingScreenProps) => {
  const { recording, toggleRecording, recordingMinutes, setRecordingMinutes } =
    useSettings();

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface">
      <div className="flex animate-rise-in items-center gap-6 px-6 pb-4 pt-[max(1.5rem,env(safe-area-inset-top))] motion-reduce:animate-none">
        <button
          type="button"
          data-testid="recording-back"
          onClick={onClose}
          className="flex min-h-14 items-center gap-1 rounded-xl border border-white/25 pl-4 pr-6 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
        >
          <ChevronLeft className="h-5 w-5 shrink-0" strokeWidth={2} />
          BACK
        </button>
        <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
          Recording
        </span>
      </div>

      <div className="flex-1 overflow-y-auto px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto flex w-full max-w-2xl flex-col divide-y divide-white/10">
          <ToggleRow
            label="Record video"
            description="Keeps the last few minutes of your drive."
            on={recording}
            onToggle={toggleRecording}
          />

          {recording && (
            // Stacked in portrait, where four buttons do not fit beside a label.
            <div className="flex min-h-16 animate-rise-in flex-col gap-3 py-4 motion-reduce:animate-none sm:flex-row sm:items-center sm:justify-between sm:gap-6">
              <span className="flex flex-col gap-1">
                <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
                  Video length
                </span>
                <span className="text-sm font-medium text-white/45">
                  Older video is erased as you drive.
                </span>
              </span>
              <div className="flex gap-2">
                {RECORDING_MINUTES_OPTIONS.map((minutes) => (
                  <button
                    key={minutes}
                    type="button"
                    aria-pressed={recordingMinutes === minutes}
                    onClick={() => setRecordingMinutes(minutes)}
                    className={`h-14 flex-1 rounded-xl text-base font-semibold tracking-[0.12em] transition-colors motion-reduce:transition-none sm:w-20 sm:flex-none ${
                      recordingMinutes === minutes
                        ? "bg-hud-amber text-surface"
                        : "bg-white/10 text-white/70"
                    }`}
                  >
                    {minutes} MIN
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
