import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Play } from "lucide-react";
import { ClipPlayer } from "@/components/ClipPlayer";
import { ToggleRow } from "@/components/ToggleRow";
import { useRecording } from "@/context/RecordingContext";
import {
  RECORDING_MAX_VIDEOS_OPTIONS,
  RECORDING_MINUTES_OPTIONS,
  useSettings,
} from "@/context/SettingsContext";
import { recordingAmount, recordingStarted } from "@/lib/driveRecorder";
import type { RecordedSegment } from "@/lib/recordingStore";
import {
  CLIP_ENTER_STAGGER_MS,
  ERASE_CONFIRM_MESSAGE,
  recordingProblem,
  savedNotice,
} from "./consts";

export * from "./consts";

const ACTION_CLASS =
  "flex h-14 flex-1 items-center justify-center rounded-xl border border-white/25 px-5 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] disabled:opacity-30 motion-reduce:transition-none";

type OptionRowProps = {
  label: string;
  description: string;
  options: readonly number[];
  selected: number;
  onSelect: (option: number) => void;
  optionLabel: (option: number) => string;
};

/** A setting picked from a few numbers, each one a button wide enough to hit. */
const OptionRow = ({
  label,
  description,
  options,
  selected,
  onSelect,
  optionLabel,
}: OptionRowProps) => (
  // Stacked in portrait, where four buttons do not fit beside a label.
  <div className="flex min-h-16 animate-rise-in flex-col gap-3 py-4 motion-reduce:animate-none sm:flex-row sm:items-center sm:justify-between sm:gap-6">
    <span className="flex flex-col gap-1">
      <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
        {label}
      </span>
      <span className="text-sm font-medium text-white/45">{description}</span>
    </span>
    <div className="flex gap-2">
      {options.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={selected === option}
          onClick={() => onSelect(option)}
          className={`h-14 flex-1 rounded-xl text-base font-semibold tracking-[0.12em] transition-colors motion-reduce:transition-none sm:w-20 sm:flex-none ${
            selected === option
              ? "bg-hud-amber text-surface"
              : "bg-white/10 text-white/70"
          }`}
        >
          {optionLabel(option)}
        </button>
      ))}
    </div>
  </div>
);

type RecordingScreenProps = {
  onClose: () => void;
  /**
   * Lists the kept video above the settings. Set when the screen was opened
   * from the REC pill, by someone who came for the video and would otherwise
   * have to scroll past the settings to reach it.
   */
  videoFirst?: boolean;
};

/**
 * Full-screen home for the recording settings, opened from the settings panel.
 * The switch is the top row and the only setting until it is on, so someone who
 * does not record is never shown choices that would do nothing. Video already
 * kept stays reachable with the switch off, or turning recording off after an
 * incident would hide the footage of it.
 */
export const RecordingScreen = ({
  onClose,
  videoFirst = false,
}: RecordingScreenProps) => {
  const {
    recording,
    toggleRecording,
    recordingMinutes,
    setRecordingMinutes,
    recordingMaxVideos,
    setRecordingMaxVideos,
  } = useSettings();
  const recorder = useRecording();
  const listKept = recorder?.listKept;
  const status = recorder?.status;
  const [kept, setKept] = useState<readonly RecordedSegment[]>([]);
  const [saving, setSaving] = useState(false);
  /** How many files the last SAVE ALL sent to downloads. */
  const [savedCount, setSavedCount] = useState(0);
  const [openId, setOpenId] = useState<number>();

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
  const newestFirst = [...kept].reverse();
  const openClip = kept.find(({ id }) => id === openId);
  const totalMs = kept.reduce((sum, clip) => sum + clip.durationMs, 0);
  const totalBytes = kept.reduce((sum, clip) => sum + clip.bytes, 0);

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

      <div className="flex flex-1 flex-col overflow-y-auto px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto flex w-full max-w-2xl flex-col divide-y divide-white/10">
          <ToggleRow
            label="Record video"
            description="Keeps the last part of your drive as video."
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
            <OptionRow
              label="Video length"
              description="How long each saved video runs."
              options={RECORDING_MINUTES_OPTIONS}
              selected={recordingMinutes}
              onSelect={setRecordingMinutes}
              optionLabel={(minutes) => `${minutes} MIN`}
            />
          )}

          {recording && (
            <OptionRow
              label="Videos saved"
              description="The oldest is erased to make room."
              options={RECORDING_MAX_VIDEOS_OPTIONS}
              selected={recordingMaxVideos}
              onSelect={setRecordingMaxVideos}
              optionLabel={String}
            />
          )}
        </div>

        {recorder && kept.length > 0 && (
          <section
            className={`mx-auto flex w-full max-w-2xl flex-col ${
              videoFirst ? "order-first pb-6" : "pt-8"
            }`}
          >
            <h2 className="flex animate-rise-in items-baseline justify-between pb-1 text-sm font-semibold tracking-[0.24em] text-hud-amber/80 motion-reduce:animate-none">
              SAVED VIDEO
              <span
                data-testid="recording-kept"
                className="tabular-nums tracking-[0.12em] text-white/60"
              >
                {recordingAmount(totalMs, totalBytes).toUpperCase()}
              </span>
            </h2>
            <div className="flex flex-col divide-y divide-white/10 border-t border-white/10">
              {newestFirst.map((clip, index) => (
                <button
                  key={clip.id}
                  type="button"
                  data-testid="recording-clip"
                  onClick={() => setOpenId(clip.id)}
                  style={{
                    animationDelay: `${(index + 1) * CLIP_ENTER_STAGGER_MS}ms`,
                  }}
                  className="flex min-h-16 animate-rise-in items-center gap-4 py-4 text-left motion-reduce:animate-none"
                >
                  <Play
                    className="h-6 w-6 shrink-0 text-hud-amber"
                    strokeWidth={2}
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
                      {recordingStarted(clip)}
                    </span>
                    <span className="text-sm font-medium text-white/45">
                      {status === "recording" && index === 0
                        ? "Recording now."
                        : recordingAmount(clip.durationMs, clip.bytes)}
                    </span>
                  </span>
                  <ChevronRight
                    className="h-5 w-5 shrink-0 text-white/60"
                    strokeWidth={2}
                  />
                </button>
              ))}
            </div>
            <div className="flex gap-2 pt-4">
              <button
                type="button"
                data-testid="recording-save"
                disabled={saving}
                onClick={() => {
                  setSaving(true);
                  void recorder
                    .saveKept()
                    .then(setSavedCount, () => undefined)
                    .finally(() => setSaving(false));
                }}
                className={ACTION_CLASS}
              >
                SAVE ALL
              </button>
              <button
                type="button"
                data-testid="recording-erase"
                onClick={() => {
                  if (!window.confirm(ERASE_CONFIRM_MESSAGE)) {
                    return;
                  }
                  setSavedCount(0);
                  void recorder
                    .eraseKept()
                    .catch(() => undefined)
                    .finally(() => setRevision((previous) => previous + 1));
                }}
                className={ACTION_CLASS}
              >
                ERASE ALL
              </button>
            </div>
            {savedCount > 0 && (
              <p
                data-testid="recording-saved-notice"
                className="animate-swap-in pt-3 text-sm font-semibold tracking-[0.06em] text-hud-amber motion-reduce:animate-none"
              >
                {savedNotice(savedCount)}
              </p>
            )}
          </section>
        )}
      </div>

      {recorder && openClip && (
        <ClipPlayer
          clip={openClip}
          read={recorder.readKept}
          save={recorder.saveKept}
          erase={recorder.eraseKept}
          onErased={() => {
            setOpenId(undefined);
            setRevision((previous) => previous + 1);
          }}
          onClose={() => setOpenId(undefined)}
        />
      )}
    </div>
  );
};
