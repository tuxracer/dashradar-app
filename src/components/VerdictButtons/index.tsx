import { useEffect, useState } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { useSampleUpload } from "@/context/SampleUploadContext";
import { useSettings } from "@/context/SettingsContext";
import type { Verdict } from "@/lib/roboflowUpload";
import { VERDICT_CONFIRM_MS } from "./consts";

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

/**
 * Developer option: while a detection is waiting to upload, the glass itself
 * is the question. A tap anywhere on the left half says the detection was
 * wrong and sends the frame as holding nothing; anywhere on the right says it
 * was right and sends it with the model's boxes. Half a screen is a target a
 * hand finds without a look. The halves are tinted, not opaque, so the meter
 * stays readable underneath, and they stop short of the status bar so the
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

  const offering = (upload?.awaitingVerdict ?? 0) > 0;
  if (!upload || settingsOpen || (!offering && !chosen)) {
    return null;
  }
  return (
    <>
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
            </span>
          </button>
        ),
      )}
    </>
  );
};
