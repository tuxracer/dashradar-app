import { useEffect, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { ROW_ENTER_STAGGER_MS } from "@/components/DeveloperScreen";
import { RATING_TEXT } from "@/components/UploadToast";
import { useSampleUpload } from "@/context/SampleUploadContext";
import type { UploadLogEntry } from "@/lib/roboflowUpload";
import { LOG_STAGGER_ROWS, REFUSED_TEXT } from "./consts";

export * from "./consts";

const timeFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

type UploadLogScreenProps = {
  onClose: () => void;
};

/**
 * Developer screen listing every frame the uploader finished with, newest
 * first, read from the on-device log. Uploads keep landing while settings are
 * open, so the list is read again whenever the uploader's counts move.
 */
export const UploadLogScreen = ({ onClose }: UploadLogScreenProps) => {
  const upload = useSampleUpload();
  const readLog = upload?.readLog;
  const uploaded = upload?.uploaded;
  const queued = upload?.queued;
  const [entries, setEntries] = useState<readonly UploadLogEntry[]>();

  useEffect(() => {
    let cancelled = false;
    void (readLog?.() ?? Promise.resolve([])).then((read) => {
      if (!cancelled) {
        setEntries(read);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [readLog, uploaded, queued]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface">
      <div className="flex animate-rise-in items-center gap-6 px-6 pb-4 pt-[max(1.5rem,env(safe-area-inset-top))] motion-reduce:animate-none">
        <button
          type="button"
          data-testid="upload-log-back"
          onClick={onClose}
          className="flex min-h-14 items-center gap-1 rounded-xl border border-white/25 pl-4 pr-6 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
        >
          <ChevronLeft className="h-5 w-5 shrink-0" strokeWidth={2} />
          BACK
        </button>
        <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
          Upload log
        </span>
        {entries && entries.length > 0 && (
          <span className="ml-auto text-base font-semibold tabular-nums tracking-[0.12em] text-white/60">
            {entries.length}
          </span>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto flex w-full max-w-2xl flex-col divide-y divide-white/10">
          {entries?.length === 0 && (
            <span className="animate-rise-in py-4 text-sm font-medium text-white/45 motion-reduce:animate-none">
              Nothing has been sent to Roboflow from this device yet.
            </span>
          )}
          {entries?.map((entry, index) => (
            <div
              // Two entries can share a name: a frame sent again after a reset
              // of the project, or refused and retaken.
              key={`${entry.at}-${entry.name}`}
              data-testid="upload-log-entry"
              style={{
                animationDelay: `${Math.min(index, LOG_STAGGER_ROWS) * ROW_ENTER_STAGGER_MS}ms`,
              }}
              className="flex min-h-16 animate-rise-in items-center justify-between gap-6 py-3 motion-reduce:animate-none"
            >
              <span className="flex min-w-0 flex-col gap-1">
                <span className="text-lg font-semibold tabular-nums tracking-[0.06em] text-white/90">
                  {timeFormat.format(entry.at)}
                </span>
                <span className="truncate text-sm font-medium text-white/45">
                  {entry.project} · {entry.name}
                </span>
              </span>
              <span
                className={`shrink-0 text-base font-semibold tracking-[0.12em] ${
                  entry.outcome === "refused"
                    ? "text-red-500"
                    : entry.rating === "unrated"
                      ? "text-white/60"
                      : "text-hud-amber"
                }`}
              >
                {entry.outcome === "refused"
                  ? REFUSED_TEXT
                  : RATING_TEXT[entry.rating]}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
