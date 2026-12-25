import { useEffect, useState } from "react";
import { CloudOff, CloudUpload, ThumbsDown, ThumbsUp } from "lucide-react";
import { useSampleUpload } from "@/context/SampleUploadContext";
import type { Rating, UploadFailure } from "@/lib/roboflowUpload";
import {
  RATING_TEXT,
  RATINGS,
  UPLOAD_FAILURE_TEXT,
  UPLOAD_TOAST_MS,
} from "./consts";

export * from "./consts";

type Landed = Readonly<Record<Rating, number>>;

/** What is on the glass: the frames that landed, or why one did not. */
type Notice = { landed: Landed } | { failure: UploadFailure };

const NONE_LANDED: Landed = { correct: 0, wrong: 0, unrated: 0 };

const RATING_ICON: Record<Rating, typeof ThumbsUp> = {
  correct: ThumbsUp,
  wrong: ThumbsDown,
  unrated: CloudUpload,
};

/**
 * Developer option: says how an upload to Roboflow went, under the status
 * bar at the top of the glass, clear of the meter and what it reads. It names
 * how each frame was labeled, since a thumbs down that landed as an unrated
 * frame is the mistake worth catching. Frames landing while it is up add to
 * its counts and hold it there, so a queue emptying after a dead zone reads as
 * one message and not a strobe of them. A failure shows once when it starts,
 * not on every retry, so a long dead zone is one notice too.
 */
export const UploadToast = () => {
  const upload = useSampleUpload();
  const landed = upload?.landed ?? NONE_LANDED;
  const failure = upload?.failure;
  const [seenLanded, setSeenLanded] = useState(landed);
  const [seenFailure, setSeenFailure] = useState(failure);
  const [notice, setNotice] = useState<Notice>();
  if (failure !== seenFailure) {
    setSeenFailure(failure);
    if (failure) {
      setNotice({ failure });
    }
  }
  if (landed !== seenLanded) {
    setSeenLanded(landed);
    const before = notice && "landed" in notice ? notice.landed : NONE_LANDED;
    const add = (rating: Rating) =>
      before[rating] + Math.max(landed[rating] - seenLanded[rating], 0);
    setNotice({
      landed: {
        correct: add("correct"),
        wrong: add("wrong"),
        unrated: add("unrated"),
      },
    });
  }

  useEffect(() => {
    if (!notice) {
      return;
    }
    const timer = window.setTimeout(() => {
      setNotice(undefined);
    }, UPLOAD_TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  if (!notice) {
    return null;
  }
  const failed = "failure" in notice;
  const shown = failed
    ? []
    : RATINGS.filter((rating) => notice.landed[rating] > 0);
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(max(0.75rem,env(safe-area-inset-top))+3.75rem)] z-40 flex justify-center">
      <div
        data-testid="upload-toast"
        data-failed={failed}
        className={`flex animate-drop-in items-center gap-5 rounded-full border bg-surface/80 px-6 py-3 text-xl font-semibold tracking-[0.2em] motion-reduce:animate-none ${
          failed
            ? "border-red-500/60 text-red-500"
            : "border-hud-amber/60 text-hud-amber"
        }`}
      >
        {failed ? (
          <span className="flex items-center gap-3">
            <CloudOff className="h-7 w-7 shrink-0" strokeWidth={2.5} />
            {UPLOAD_FAILURE_TEXT[notice.failure]}
          </span>
        ) : (
          <>
            <span>UPLOADED</span>
            {shown.map((rating) => {
              const Icon = RATING_ICON[rating];
              const count = notice.landed[rating];
              return (
                <span
                  key={rating}
                  data-testid={`upload-toast-${rating}`}
                  className="flex items-center gap-2"
                >
                  <Icon className="h-7 w-7 shrink-0" strokeWidth={2.5} />
                  {/* One kind spells its word out; several fall back to
                      counts so the pill still fits a phone's width. */}
                  {shown.length === 1 && RATING_TEXT[rating]}
                  {(shown.length > 1 || count > 1) && (
                    <span className="tabular-nums">{count}</span>
                  )}
                </span>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
};
