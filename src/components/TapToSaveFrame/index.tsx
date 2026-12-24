import { useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { useDetection } from "@/context/DetectionContext";
import { useSettings } from "@/context/SettingsContext";
import { CAPTURE_NOTICE_MS, INTERACTIVE_SELECTOR } from "./consts";

export * from "./consts";

/**
 * What a tap did, drawn to be read in one glance from the driver's seat: the
 * whole glass washes amber for an instant inside a viewfinder frame, the way a
 * camera answers its shutter, and a badge the size of a fist holds the verdict
 * in the middle of the screen. A failed save gets the badge in red and no
 * wash, so the two cannot be mistaken for each other at the edge of vision.
 */
export const CaptureNotice = ({ saved }: { saved: boolean }) => {
  const Icon = saved ? Check : X;
  return (
    <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center">
      {saved && (
        <div className="absolute inset-0 animate-capture-flash bg-hud-amber/30 motion-reduce:hidden">
          <div className="absolute inset-3 rounded-[2rem] border-4 border-hud-amber" />
        </div>
      )}
      <div
        className={`flex animate-capture-badge flex-col items-center gap-3 rounded-[2rem] border-2 bg-black/80 px-12 py-7 backdrop-blur-sm motion-reduce:animate-none ${
          saved
            ? "border-hud-amber text-hud-amber shadow-[0_0_60px_rgba(255,179,64,0.45)]"
            : "border-red-500 text-red-500"
        }`}
      >
        <Icon className="h-24 w-24" strokeWidth={3} />
        <span className="pl-[0.3em] text-4xl font-bold tracking-[0.3em]">
          {saved ? "SAVED" : "NO FRAME"}
        </span>
      </div>
    </div>
  );
};

type Notice = { id: number; saved: boolean };

/**
 * Developer option: a tap anywhere on the glass downloads the frame in view,
 * for collecting what the detector should have found. Listens on the window
 * rather than covering the screen with a target, so every control underneath
 * keeps working.
 */
export const TapToSaveFrame = () => {
  const { tapToSaveFrame, settingsOpen } = useSettings();
  const { saveCurrentFrame } = useDetection();
  const [notice, setNotice] = useState<Notice>();

  const listening = tapToSaveFrame && !settingsOpen;
  useEffect(() => {
    if (!listening) {
      return;
    }
    let cancelled = false;
    const handleClick = (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest(INTERACTIVE_SELECTOR)
      ) {
        return;
      }
      void saveCurrentFrame().then((saved) => {
        if (!cancelled) {
          setNotice({ id: performance.now(), saved });
        }
      });
    };
    window.addEventListener("click", handleClick);
    return () => {
      cancelled = true;
      window.removeEventListener("click", handleClick);
    };
  }, [listening, saveCurrentFrame]);

  useEffect(() => {
    if (!notice) {
      return;
    }
    const timer = window.setTimeout(() => {
      setNotice(undefined);
    }, CAPTURE_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  if (!notice || !listening) {
    return null;
  }
  // Keyed by tap, so a second tap replays the whole answer.
  return <CaptureNotice key={notice.id} saved={notice.saved} />;
};
