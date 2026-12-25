import { useEffect, useRef, useState } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { useSampleUpload } from "@/context/SampleUploadContext";
import { useSettings } from "@/context/SettingsContext";
import { offerCutoutRegion } from "@/lib/roboflowUpload";
import type { Verdict } from "@/lib/roboflowUpload";
import {
  MS_PER_SECOND,
  VERDICT_CONFIRM_MS,
  VERDICT_PICTURE_MAX_SIDE_PX,
} from "./consts";

export * from "./consts";

/**
 * The two halves. Each differs from the other by side, by brightness, and by
 * icon, so the pair reads without relying on any one of them.
 */
const HALVES: readonly {
  verdict: Verdict;
  Icon: typeof ThumbsUp;
  word: string;
  place: string;
  idle: string;
  lit: string;
}[] = [
  {
    verdict: "wrong",
    Icon: ThumbsDown,
    word: "WRONG",
    place: "left-0 items-start border-r border-white/20 pl-[5vw]",
    idle: "bg-white/[0.05] text-white/55",
    lit: "bg-white text-surface",
  },
  {
    verdict: "correct",
    Icon: ThumbsUp,
    word: "RIGHT",
    place: "right-0 items-end pr-[5vw]",
    idle: "bg-hud-amber/[0.12] text-hud-amber",
    lit: "bg-hud-amber text-surface",
  },
];

const secondsUntil = (endsAt: number) =>
  Math.max(0, Math.ceil((endsAt - Date.now()) / MS_PER_SECOND));

/**
 * The seconds left before silence is taken as a thumbs down. A stepped
 * number on a one-second timer, so an open question costs a frame a second
 * rather than a running animation. Keyed by its deadline, so a new one starts
 * it over.
 */
const Countdown = ({ endsAt }: { endsAt: number }) => {
  const [seconds, setSeconds] = useState(() => secondsUntil(endsAt));
  useEffect(() => {
    const timer = window.setInterval(() => {
      setSeconds(secondsUntil(endsAt));
    }, MS_PER_SECOND);
    return () => window.clearInterval(timer);
  }, [endsAt]);
  return (
    <span
      data-testid="verdict-countdown"
      className="text-[min(9vh,2.75rem)] font-bold leading-none tabular-nums"
    >
      {seconds}
    </span>
  );
};

/**
 * Developer option: while a detection is waiting to upload, the glass itself
 * is the question. A tap anywhere on the left half says the detection was
 * wrong and sends the frame as holding nothing; anywhere on the right says it
 * was right and sends it with the model's boxes. No tap is taken as wrong, and
 * the number under that thumb counts down to it. Half a screen is a target a
 * hand finds without a look. Between them sits the picture being asked about,
 * which lets taps through to the half under it. The question replaces the
 * meter outright, on an opaque backdrop, so the detection it is asking about
 * is never also announced underneath. It stops short of the status bar so the
 * settings gear keeps working.
 */
export const VerdictButtons = () => {
  const upload = useSampleUpload();
  const { settingsOpen } = useSettings();
  const [chosen, setChosen] = useState<Verdict>();

  useEffect(() => {
    if (!chosen) {
      return;
    }
    const timer = window.setTimeout(() => {
      setChosen(undefined);
    }, VERDICT_CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [chosen]);

  // Drawn from the frame being asked about, not the meter's contact card,
  // which leaves with the signal while the question stays up. Nothing clears
  // the canvas once the answer is in, so the picture lasts as long as the
  // lit half does.
  const pictureRef = useRef<HTMLCanvasElement>(null);
  const offered = upload?.offered;
  useEffect(() => {
    if (!offered) {
      return;
    }
    let cancelled = false;
    void createImageBitmap(offered.image)
      .then((bitmap) => {
        const canvas = pictureRef.current;
        const context = cancelled ? undefined : canvas?.getContext("2d");
        if (canvas && context) {
          const { sx, sy, side } = offerCutoutRegion(
            bitmap,
            offered.detections,
          );
          const pixels = Math.round(
            Math.min(side, VERDICT_PICTURE_MAX_SIDE_PX),
          );
          canvas.width = pixels;
          canvas.height = pixels;
          context.drawImage(bitmap, sx, sy, side, side, 0, 0, pixels, pixels);
          canvas.dataset.drawn = "true";
        }
        bitmap.close();
      })
      .catch(() => {
        // A frame that will not decode leaves the question without a picture.
      });
    return () => {
      cancelled = true;
    };
  }, [offered]);

  const offering = (upload?.awaitingVerdict ?? 0) > 0;
  if (!upload || settingsOpen || (!offering && !chosen)) {
    return null;
  }
  return (
    <>
      <div
        data-testid="verdict-backdrop"
        className="fixed inset-x-0 bottom-0 top-16 z-40 bg-surface"
      />
      {HALVES.filter(({ verdict }) => !chosen || verdict === chosen).map(
        ({ verdict, Icon, word, place, idle, lit }) => (
          <button
            key={verdict}
            type="button"
            data-testid={`verdict-${verdict}`}
            disabled={chosen !== undefined}
            onClick={() => {
              setChosen(verdict);
              upload.resolveVerdict(verdict);
            }}
            className={`fixed bottom-0 top-16 z-40 flex w-1/2 animate-swap-in flex-col justify-center transition-colors motion-reduce:animate-none motion-reduce:transition-none ${place} ${
              chosen === verdict ? lit : idle
            }`}
          >
            <span className="flex flex-col items-center gap-[2vh]">
              <Icon className="size-[min(30vh,8rem)]" strokeWidth={1.75} />
              <span className="pl-[0.24em] text-[min(5vh,1.5rem)] font-bold tracking-[0.24em]">
                {word}
              </span>
              {verdict === "wrong" &&
                !chosen &&
                upload.offerEndsAt !== undefined && (
                  <Countdown
                    key={upload.offerEndsAt}
                    endsAt={upload.offerEndsAt}
                  />
                )}
            </span>
          </button>
        ),
      )}
      <div className="pointer-events-none fixed inset-x-0 bottom-0 top-16 z-40 flex items-center justify-center portrait:items-start portrait:pt-[6vh]">
        <canvas
          ref={pictureRef}
          data-testid="verdict-picture"
          data-drawn="false"
          className="size-[min(56vh,40vw)] rounded border-2 border-white/40 bg-surface data-[drawn=false]:invisible portrait:size-[min(26vh,72vw)]"
        />
      </div>
    </>
  );
};
