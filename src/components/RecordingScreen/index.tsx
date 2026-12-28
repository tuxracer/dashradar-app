import { useEffect, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { ToggleRow } from "@/components/ToggleRow";
import { useRecording } from "@/context/RecordingContext";
import {
  RECORDING_MINUTES_OPTIONS,
  useSettings,
} from "@/context/SettingsContext";
import { MS_PER_MINUTE } from "@/lib/driveRecorder";
import type { RecordedSegment } from "@/lib/recordingStore";
import {
  BYTES_PER_MEGABYTE,
  ERASE_CONFIRM_MESSAGE,
  recordingProblem,
} from "./consts";

export * from "./consts";

const megabytes = new Intl.NumberFormat(undefined, {
  style: "unit",
  unit: "megabyte",
  maximumFractionDigits: 0,
});

/** How much video is kept, as it reads beside the row: "6 MIN · 310 MB". */
const keptReadout = (kept: readonly RecordedSegment[]): string => {
  const durationMs = kept.reduce((sum, clip) => sum + clip.durationMs, 0);
  const bytes = kept.reduce((sum, clip) => sum + clip.bytes, 0);
  const minutes = Math.max(1, Math.round(durationMs / MS_PER_MINUTE));
  return `${minutes} MIN · ${megabytes.format(bytes / BYTES_PER_MEGABYTE).toUpperCase()}`;
};

const ACTION_CLASS =
  "flex h-14 flex-1 items-center justify-center rounded-xl border border-white/25 px-5 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] disabled:opacity-30 motion-reduce:transition-none sm:flex-none";

type RecordingScreenProps = {
  onClose: () => void;
};

/**
 * Full-screen home for the recording settings, opened from the settings panel.
 * The switch is the top row and the only setting until it is on, so someone who
 * does not record is never shown choices that would do nothing. Video already
 * kept stays reachable with the switch off, or turning recording off after an
 * incident would hide the footage of it.
 */
export const RecordingScreen = ({ onClose }: RecordingScreenProps) => {
  const { recording, toggleRecording, recordingMinutes, setRecordingMinutes } =
    useSettings();
  const recorder = useRecording();
  const listKept = recorder?.listKept;
  const status = recorder?.status;
  const [kept, setKept] = useState<readonly RecordedSegment[]>([]);
  const [saving, setSaving] = useState(false);

  // Bumped to read the kept video again after it has been erased.
  const [revision, setRevision] = useState(0);

  // Read on opening and whenever recording starts or stops, which is when
  // what is kept changes by more than a few seconds of video.
  useEffect(() => {
    if (!listKept) {
      return;
    }
    let cancelled = false;
    listKept().then(
      (clips) => {
        if (!cancelled) {
          setKept(clips);
        }
      },
      () => {
        // Storage that cannot be read has nothing to offer for saving.
        if (!cancelled) {
          setKept([]);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [listKept, status, revision]);

  const problem = recorder && recordingProblem(recorder);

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

          {recording && problem && (
            <p
              data-testid="recording-problem"
              className="animate-rise-in py-4 text-base font-semibold tracking-[0.06em] text-hud-amber motion-reduce:animate-none"
            >
              {problem}
            </p>
          )}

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

          {recorder && kept.length > 0 && (
            <div className="flex min-h-16 animate-rise-in flex-col gap-3 py-4 motion-reduce:animate-none sm:flex-row sm:items-center sm:justify-between sm:gap-6">
              <span className="flex flex-col gap-1">
                <span className="flex items-baseline gap-3">
                  <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
                    Saved video
                  </span>
                  <span
                    data-testid="recording-kept"
                    className="text-base font-semibold tabular-nums tracking-[0.12em] text-white/60"
                  >
                    {keptReadout(kept)}
                  </span>
                </span>
                <span className="text-sm font-medium text-white/45">
                  Downloads the video kept on this phone.
                </span>
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  data-testid="recording-save"
                  disabled={saving}
                  onClick={() => {
                    setSaving(true);
                    void recorder
                      .saveKept()
                      .catch(() => undefined)
                      .finally(() => setSaving(false));
                  }}
                  className={ACTION_CLASS}
                >
                  SAVE
                </button>
                <button
                  type="button"
                  data-testid="recording-erase"
                  onClick={() => {
                    if (!window.confirm(ERASE_CONFIRM_MESSAGE)) {
                      return;
                    }
                    void recorder
                      .eraseKept()
                      .catch(() => undefined)
                      .finally(() => setRevision((previous) => previous + 1));
                  }}
                  className={ACTION_CLASS}
                >
                  ERASE
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
