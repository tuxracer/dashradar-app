import { useEffect, useState } from "react";
import { CloudOff, CloudUpload } from "lucide-react";
import { useSampleUpload } from "@/context/SampleUploadContext";
import type { UploadFailure } from "@/lib/roboflowUpload";
import { UPLOAD_FAILURE_TEXT, UPLOAD_TOAST_MS } from "./consts";

export * from "./consts";

/** What is on the glass: how many frames landed, or why one did not. */
type Notice = { landed: number } | { failure: UploadFailure };

/**
 * Developer option: says how an upload to Roboflow went, under the status
 * bar at the top of the glass, clear of the meter and what it reads. Frames
 * landing while it is up add to its count and hold it there, so a queue
 * emptying after a dead zone reads as one message and not a strobe of them. A failure shows once when it starts, not
 * on every retry, so a long dead zone is one notice too.
 */
export const UploadToast = () => {
  const upload = useSampleUpload();
  const uploaded = upload?.uploaded ?? 0;
  const failure = upload?.failure;
  const [seenUploaded, setSeenUploaded] = useState(uploaded);
  const [seenFailure, setSeenFailure] = useState(failure);
  const [notice, setNotice] = useState<Notice>();
  if (failure !== seenFailure) {
    setSeenFailure(failure);
    if (failure) {
      setNotice({ failure });
    }
  }
  if (uploaded !== seenUploaded) {
    setSeenUploaded(uploaded);
    const before = notice && "landed" in notice ? notice.landed : 0;
    setNotice({ landed: before + Math.max(uploaded - seenUploaded, 0) });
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
  const Icon = failed ? CloudOff : CloudUpload;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(max(0.75rem,env(safe-area-inset-top))+3.75rem)] z-40 flex justify-center">
      <div
        data-testid="upload-toast"
        data-failed={failed}
        className={`flex animate-drop-in items-center gap-3 rounded-full border bg-surface/80 px-6 py-3 text-xl font-semibold tracking-[0.2em] motion-reduce:animate-none ${
          failed
            ? "border-red-500/60 text-red-500"
            : "border-hud-amber/60 text-hud-amber"
        }`}
      >
        <Icon className="h-7 w-7 shrink-0" strokeWidth={2.5} />
        {failed
          ? UPLOAD_FAILURE_TEXT[notice.failure]
          : notice.landed > 1
            ? `UPLOADED ${notice.landed}`
            : "UPLOADED"}
      </div>
    </div>
  );
};
