import { useEffect, useState, useSyncExternalStore } from "react";
import { Play } from "lucide-react";
import { ClipPlayer } from "@/components/ClipPlayer";
import { savedNotice } from "@/components/RecordingScreen";
import { ToggleRow } from "@/components/ToggleRow";
import {
  createDriveRecorder,
  recordingAmount,
  recordingStarted,
} from "@/lib/driveRecorder";
import type { DriveRecorder } from "@/lib/driveRecorder";
import {
  createIndexedDbRecordingStore,
  HOST_RECORDING_DB_NAME,
} from "@/lib/recordingStore";
import type { RecordedSegment } from "@/lib/recordingStore";
import {
  HOST_CLIPS_REFRESH_MS,
  HOST_ERASE_CONFIRM_MESSAGE,
  HOST_RECORDING_BITS_PER_SECOND,
  HOST_RECORDING_MAX_VIDEOS,
  HOST_RECORDING_MINUTES,
  HOST_RECORDING_STORAGE_KEY,
  hostRecordingLine,
} from "./consts";

export * from "./consts";

const ACTION_CLASS =
  "flex h-11 flex-1 items-center justify-center rounded-xl border border-white/25 px-4 text-sm font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] disabled:opacity-30 motion-reduce:transition-none";

const createHostRecorder = () =>
  createDriveRecorder({
    store: createIndexedDbRecordingStore(HOST_RECORDING_DB_NAME),
    minutes: HOST_RECORDING_MINUTES,
    maxVideos: HOST_RECORDING_MAX_VIDEOS,
    bitsPerSecond: HOST_RECORDING_BITS_PER_SECOND,
  });

const readSwitch = (): boolean => {
  try {
    return window.localStorage.getItem(HOST_RECORDING_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
};

const writeSwitch = (on: boolean): void => {
  try {
    window.localStorage.setItem(HOST_RECORDING_STORAGE_KEY, on ? "1" : "0");
  } catch {
    // The switch still works for this visit.
  }
};

type HostRecordingProps = {
  /** The element playing the phone's stream, or undefined while there is none. */
  videoElement: HTMLVideoElement | undefined;
  /** The stream that element plays, which is what gets recorded. */
  videoStream: MediaStream | undefined;
  /** Told whenever video starts or stops being written, for the phone to show. */
  onRecording?: (recording: boolean) => void;
  /** Test seam: defaults to a recorder over the host's own IndexedDB store. */
  createRecorder?: () => DriveRecorder;
};

/**
 * The host page's dashcam: a switch that records the video a phone streams
 * here, so the phone does not have to encode and store a recording itself, and
 * the clips kept so far. Off until someone turns it on, since it writes the
 * phone's camera to this computer's disk.
 */
export const HostRecording = ({
  videoElement,
  videoStream,
  onRecording,
  createRecorder = createHostRecorder,
}: HostRecordingProps) => {
  const [recorder] = useState(createRecorder);
  const snapshot = useSyncExternalStore(
    recorder.subscribe,
    recorder.getSnapshot,
  );
  const [on, setOn] = useState(readSwitch);
  const [kept, setKept] = useState<readonly RecordedSegment[]>([]);
  const [openId, setOpenId] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  // Bumped to read the kept video again.
  const [revision, setRevision] = useState(0);
  const { status } = snapshot;

  useEffect(() => {
    onRecording?.(status === "recording");
  }, [onRecording, status]);

  useEffect(() => {
    recorder.setEnabled(on);
    return () => {
      recorder.setEnabled(false);
    };
  }, [recorder, on]);

  useEffect(() => {
    if (!videoElement || !videoStream) {
      return;
    }
    // A stream has no frame size until its first frame arrives, and a clip
    // begun before then would be cut short the moment the size appeared.
    const attach = () => {
      if (videoElement.videoWidth > 0) {
        recorder.setStream(videoStream);
      }
    };
    attach();
    videoElement.addEventListener("resize", attach);
    return () => {
      videoElement.removeEventListener("resize", attach);
      recorder.setStream(undefined);
    };
  }, [recorder, videoElement, videoStream]);

  useEffect(() => {
    let cancelled = false;
    recorder.list().then(
      (clips) => {
        if (!cancelled) {
          setKept(clips);
        }
      },
      () => {
        if (!cancelled) {
          setKept([]);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [recorder, status, revision]);

  // Clips start and are deleted with no change of status to announce them.
  useEffect(() => {
    if (status !== "recording") {
      return;
    }
    const timer = window.setInterval(() => {
      setRevision((previous) => previous + 1);
    }, HOST_CLIPS_REFRESH_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [status]);

  const newestFirst = [...kept].reverse();
  const openClip = kept.find(({ id }) => id === openId);
  const totalMs = kept.reduce((sum, clip) => sum + clip.durationMs, 0);
  const totalBytes = kept.reduce((sum, clip) => sum + clip.bytes, 0);

  return (
    <div className="flex flex-col">
      <ToggleRow
        label="Save video"
        description={hostRecordingLine(on, snapshot)}
        on={on}
        onToggle={() => {
          writeSwitch(!on);
          setOn(!on);
        }}
      />
      {kept.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="flex items-baseline justify-between text-[11px] font-semibold tracking-[0.28em] text-white/45">
            SAVED VIDEO
            <span data-testid="host-recording-kept" className="tabular-nums">
              {recordingAmount(totalMs, totalBytes).toUpperCase()}
            </span>
          </h2>
          <div className="flex max-h-64 flex-col divide-y divide-white/10 overflow-y-auto border-y border-white/10">
            {newestFirst.map((clip, index) => (
              <button
                key={clip.id}
                type="button"
                data-testid="host-recording-clip"
                onClick={() => setOpenId(clip.id)}
                className="flex items-center gap-3 py-3 text-left"
              >
                <Play
                  className="h-5 w-5 shrink-0 text-hud-amber"
                  strokeWidth={2}
                />
                <span className="flex-1 text-base font-semibold text-white/90">
                  {recordingStarted(clip)}
                </span>
                <span className="text-sm font-medium tabular-nums text-white/45">
                  {status === "recording" && index === 0
                    ? "Recording now"
                    : recordingAmount(clip.durationMs, clip.bytes)}
                </span>
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              data-testid="host-recording-save"
              disabled={saving}
              onClick={() => {
                setSaving(true);
                void recorder
                  .save()
                  .then(setSavedCount, () => undefined)
                  .finally(() => setSaving(false));
              }}
              className={ACTION_CLASS}
            >
              SAVE ALL
            </button>
            <button
              type="button"
              data-testid="host-recording-erase"
              onClick={() => {
                if (!window.confirm(HOST_ERASE_CONFIRM_MESSAGE)) {
                  return;
                }
                setSavedCount(0);
                void recorder
                  .erase()
                  .catch(() => undefined)
                  .finally(() => setRevision((previous) => previous + 1));
              }}
              className={ACTION_CLASS}
            >
              ERASE ALL
            </button>
          </div>
          {savedCount > 0 && (
            <p className="text-sm font-semibold text-hud-amber">
              {savedNotice(savedCount)}
            </p>
          )}
        </section>
      )}
      {openClip && (
        <ClipPlayer
          clip={openClip}
          read={recorder.read}
          save={recorder.save}
          erase={recorder.erase}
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
