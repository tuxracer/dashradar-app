import { useEffect, useRef, useState } from "react";
import { PenLine, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { useSampleUpload } from "@/context/SampleUploadContext";
import { useSettings } from "@/context/SettingsContext";
import { offerCutoutRegion, VERDICT_OFFER_MS } from "@/lib/roboflowUpload";
import type { Verdict } from "@/lib/roboflowUpload";
import {
  CANCEL_WORD,
  SAVE_WORD,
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
  /** How the countdown fills this half: from its outer edge, in its color. */
  fill: string;
}[] = [
  {
    verdict: "wrong",
    Icon: ThumbsDown,
    word: "WRONG",
    place: "left-0 items-start border-r border-white/20 pl-[5vw]",
    idle: "bg-white/[0.05] text-white",
    lit: "bg-white text-surface",
    fill: "origin-left bg-white/25",
  },
  {
    verdict: "correct",
    Icon: ThumbsUp,
    word: "RIGHT",
    place: "right-0 items-end pr-[5vw]",
    idle: "bg-hud-amber/[0.12] text-hud-amber",
    lit: "bg-hud-amber text-surface",
    fill: "origin-right bg-hud-amber/30",
  },
];

const percentFormat = new Intl.NumberFormat(undefined, { style: "percent" });

/**
 * The time left before silence is taken as an answer, drawn as the background
 * of the half it will be taken as filling up. Keyed by its deadline, so a new
 * one starts it over; the head start keeps a remount from restarting the
 * clock. Reduced motion gets the same fill in ten steps.
 */
const CountdownFill = ({
  endsAt,
  className,
}: {
  endsAt: number;
  className: string;
}) => {
  const [elapsed] = useState(() => VERDICT_OFFER_MS - (endsAt - Date.now()));
  return (
    <span
      data-testid="verdict-countdown"
      className={`absolute inset-0 animate-fill-x motion-reduce:[animation-timing-function:steps(10,end)] ${className}`}
      style={{
        animationDuration: `${VERDICT_OFFER_MS}ms`,
        animationDelay: `${-elapsed}ms`,
      }}
    />
  );
};

/**
 * Developer option: while a detection is waiting to upload, the glass itself
 * is the question. A tap anywhere on the left half says the detection was
 * wrong and sends the frame as holding nothing; anywhere on the right says it
 * was right and sends it with the model's boxes. No tap is taken as wrong, and
 * that half fills up as the time for it runs out. A frame with nothing
 * detected, saved by hand, turns the right half into SAVE, which keeps it on
 * the phone for its boxes to be drawn and is what no tap is taken as. Half a screen is a target a
 * hand finds without a look. Between them sits the picture being asked about,
 * which lets taps through to the half under it. Cancel, at the bottom where
 * the halves meet, throws the waiting frames away unsent; it is kept small
 * and dim next to the halves because it is rarely the answer. The question sits on an
 * opaque backdrop over the whole glass, status bar included: whatever view is
 * behind it carries on, but none of it may show around the edges, and the
 * settings gear is back the moment the question closes.
 */
export const VerdictButtons = () => {
  const upload = useSampleUpload();
  const { settingsOpen } = useSettings();
  // Carries whether the frame was bare, since the frame itself is gone by
  // the time the chosen half is lit and still has to read as what was tapped.
  const [chosen, setChosen] = useState<{ verdict: Verdict; bare: boolean }>();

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
  // Nothing was detected in the frame being asked about: there are no boxes
  // to be right about, so the other answer is to keep it for drawing them.
  const bare = chosen?.bare ?? offered?.detections.length === 0;
  // The score of the detection the picture is cut around, which is the
  // strongest one in the frame.
  const confidence = offered?.detections.reduce<number | undefined>(
    (top, { score }) => (top === undefined || score > top ? score : top),
    undefined,
  );
  const unanswered: Verdict = bare ? "correct" : "wrong";
  return (
    <>
      <div
        data-testid="verdict-backdrop"
        className="fixed inset-0 z-40 bg-surface"
      />
      {HALVES.filter(
        ({ verdict }) => !chosen || verdict === chosen.verdict,
      ).map(({ verdict, Icon, word, place, idle, lit, fill }) => {
        const saves = bare && verdict === "correct";
        const Shown = saves ? PenLine : Icon;
        return (
          <button
            key={verdict}
            type="button"
            data-testid={`verdict-${verdict}`}
            disabled={chosen !== undefined}
            onClick={() => {
              setChosen({ verdict, bare });
              upload.resolveVerdict(verdict);
            }}
            className={`fixed inset-y-0 z-40 flex w-1/2 animate-swap-in overflow-hidden flex-col justify-center transition-colors motion-reduce:animate-none motion-reduce:transition-none ${place} ${
              chosen?.verdict === verdict ? lit : idle
            }`}
          >
            {verdict === unanswered &&
              !chosen &&
              upload.offerEndsAt !== undefined && (
                <CountdownFill
                  key={upload.offerEndsAt}
                  endsAt={upload.offerEndsAt}
                  className={fill}
                />
              )}
            <span className="relative flex flex-col items-center gap-[2vh]">
              <Shown className="size-[min(30vh,8rem)]" strokeWidth={1.75} />
              <span className="pl-[0.24em] text-[min(5vh,1.5rem)] font-bold tracking-[0.24em]">
                {saves ? SAVE_WORD : word}
              </span>
            </span>
          </button>
        );
      })}
      {!chosen && (
        <button
          type="button"
          data-testid="verdict-cancel"
          onClick={upload.discardVerdict}
          className="fixed bottom-[max(3vh,env(safe-area-inset-bottom))] left-1/2 z-40 flex min-h-14 -translate-x-1/2 animate-swap-in items-center gap-2 rounded-full border border-white/25 bg-surface px-6 text-base font-semibold tracking-[0.14em] text-white/60 transition active:scale-[0.97] motion-reduce:animate-none motion-reduce:transition-none"
        >
          <X className="h-5 w-5 shrink-0" strokeWidth={2.5} />
          {CANCEL_WORD}
        </button>
      )}
      <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center portrait:items-start portrait:pt-[max(10vh,env(safe-area-inset-top))]">
        <div className="relative">
          <canvas
            ref={pictureRef}
            data-testid="verdict-picture"
            data-drawn="false"
            className="peer block size-[min(56vh,40vw)] rounded border-2 border-white/40 bg-surface data-[drawn=false]:invisible portrait:size-[min(26vh,72vw)]"
          />
          {confidence !== undefined && (
            <span
              data-testid="verdict-confidence"
              className="absolute inset-x-0.5 bottom-0.5 rounded-b bg-surface/75 py-[0.6vh] text-center text-[min(6vh,1.75rem)] font-bold tabular-nums leading-none tracking-[0.08em] text-white peer-data-[drawn=false]:invisible"
            >
              {percentFormat.format(confidence)}
            </span>
          )}
        </div>
      </div>
    </>
  );
};
