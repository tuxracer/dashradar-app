import { useEffect, useState } from "react";
import { CloudUpload } from "lucide-react";
import { useSampleUpload } from "@/context/SampleUploadContext";
import { UPLOAD_TOAST_MS } from "./consts";

export * from "./consts";

/**
 * Developer option: says a frame reached Roboflow, at the bottom of the glass
 * between the verdict thumbs. Frames landing while it is up add to its count
 * and hold it there, so a queue emptying after a dead zone reads as one
 * message and not a strobe of them.
 */
export const UploadToast = () => {
  const uploaded = useSampleUpload()?.uploaded ?? 0;
  const [seen, setSeen] = useState(uploaded);
  const [landed, setLanded] = useState(0);
  if (uploaded !== seen) {
    setSeen(uploaded);
    setLanded(landed + Math.max(uploaded - seen, 0));
  }

  useEffect(() => {
    if (landed === 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      setLanded(0);
    }, UPLOAD_TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [landed]);

  if (landed === 0) {
    return null;
  }
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[max(1.5rem,env(safe-area-inset-bottom))] z-40 flex justify-center">
      <div
        data-testid="upload-toast"
        className="flex animate-rise-in items-center gap-3 rounded-full border border-hud-amber/60 bg-surface/80 px-6 py-3 text-xl font-semibold tracking-[0.2em] text-hud-amber motion-reduce:animate-none"
      >
        <CloudUpload className="h-7 w-7 shrink-0" strokeWidth={2.5} />
        {landed > 1 ? `UPLOADED ${landed}` : "UPLOADED"}
      </div>
    </div>
  );
};
