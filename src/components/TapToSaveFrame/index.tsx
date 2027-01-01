import { useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { useDetection } from "@/context/DetectionContext";
import { useSettings } from "@/context/SettingsContext";
import { mapBoxToViewport } from "@/lib/detection";
import {
  CAPTURE_NOTICE_MS,
  FEED_PICTURE_ATTRIBUTE,
  INTERACTIVE_SELECTOR,
  RIPPLE_DELAYS_MS,
  RIPPLE_STROKE_PX,
} from "./consts";

export * from "./consts";

/** Where on the glass a tap landed, in viewport pixels. */
type TapPoint = { x: number; y: number };

/**
 * Rings spreading from the tap like a drop in water. Each grows to reach the
 * farthest corner, so the last of it crosses the whole glass wherever the
 * finger landed. Drawn as SVG strokes that do not scale with the ring, so the
 * line stays one crisp width from the first frame to the last, and only
 * transform and opacity animate.
 */
const Ripple = ({ at }: { at: TapPoint }) => {
  const radius = Math.hypot(
    Math.max(at.x, window.innerWidth - at.x),
    Math.max(at.y, window.innerHeight - at.y),
  );
  return (
    <svg className="absolute inset-0 h-full w-full motion-reduce:hidden">
      {RIPPLE_DELAYS_MS.map((delay) => (
        <circle
          key={delay}
          cx={at.x}
          cy={at.y}
          r={radius}
          fill="none"
          strokeWidth={RIPPLE_STROKE_PX}
          vectorEffect="non-scaling-stroke"
          style={{
            transformOrigin: `${at.x}px ${at.y}px`,
            animationDelay: `${delay}ms`,
          }}
          className="animate-capture-ripple stroke-hud-amber"
        />
      ))}
    </svg>
  );
};

/**
 * What a tap did, drawn to be read in one glance from the driver's seat and
 * otherwise as little as possible: the ripple says the tap landed, and a bare
 * mark in the middle of the glass says how it went. No plate behind the mark,
 * which would cut a hole in every ring that crossed it. A failed save gets the
 * mark in red and no ripple, so the two cannot be mistaken for each other at
 * the edge of vision.
 */
export const CaptureNotice = ({
  saved,
  at,
}: {
  saved: boolean;
  at: TapPoint;
}) => {
  const Icon = saved ? Check : X;
  return (
    <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center overflow-hidden">
      {saved && <Ripple at={at} />}
      <div
        className={`relative flex animate-capture-badge flex-col items-center gap-2 motion-reduce:animate-none ${
          saved ? "text-hud-amber" : "text-red-500"
        }`}
      >
        <Icon className="h-20 w-20" strokeWidth={2.5} />
        <span className="pl-[0.3em] text-3xl font-semibold tracking-[0.3em]">
          {saved ? "SAVED" : "NO FRAME"}
        </span>
      </div>
    </div>
  );
};

type Notice = { id: number; saved: boolean; at: TapPoint };

const WHOLE_PICTURE = { xmin: 0, ymin: 0, xmax: 1, ymax: 1 };

/**
 * Whether a tap missed the picture a view is showing. A video is fitted inside
 * its element, so the bars beside it are the element but not the picture. With
 * no picture on the glass there is nothing to miss.
 */
const missedPicture = ({ x, y }: TapPoint): boolean => {
  const picture = document.querySelector(`[${FEED_PICTURE_ATTRIBUTE}]`);
  if (!picture) {
    return false;
  }
  const bounds = picture.getBoundingClientRect();
  const fitted =
    picture instanceof HTMLVideoElement && picture.videoWidth > 0
      ? mapBoxToViewport(
          WHOLE_PICTURE,
          { width: picture.videoWidth, height: picture.videoHeight },
          bounds,
        )
      : { left: 0, top: 0, width: bounds.width, height: bounds.height };
  const left = bounds.left + fitted.left;
  const top = bounds.top + fitted.top;
  return (
    x < left || x > left + fitted.width || y < top || y > top + fitted.height
  );
};

/**
 * Developer option: a tap on the glass downloads the frame in view, for
 * collecting what the detector should have found. Where a view shows the
 * picture, only a tap on it counts. Listens on the window rather than covering
 * the screen with a target, so every control underneath keeps working.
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
      const at = { x: event.clientX, y: event.clientY };
      if (missedPicture(at)) {
        return;
      }
      void saveCurrentFrame().then((saved) => {
        if (!cancelled) {
          setNotice({ id: performance.now(), saved, at });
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
  return <CaptureNotice key={notice.id} saved={notice.saved} at={notice.at} />;
};
