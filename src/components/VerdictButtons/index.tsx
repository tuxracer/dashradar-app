import { useEffect, useState } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { useSampleUpload } from "@/context/SampleUploadContext";
import { useSettings } from "@/context/SettingsContext";
import type { Verdict } from "@/lib/roboflowUpload";
import { VERDICT_CONFIRM_MS } from "./consts";

export * from "./consts";

const VERDICTS: readonly {
  verdict: Verdict;
  Icon: typeof ThumbsUp;
  side: string;
}[] = [
  { verdict: "wrong", Icon: ThumbsDown, side: "left-4" },
  { verdict: "correct", Icon: ThumbsUp, side: "right-4" },
];

/**
 * Developer option: while a detection is waiting to upload, a thumb in each
 * bottom corner says whether it was right. Down sends the frame as holding
 * nothing, up sends it with the model's boxes. One in each corner so either is
 * a blind reach from the driver's seat, and neither covers the meter.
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
      {VERDICTS.filter(({ verdict }) => !chosen || verdict === chosen).map(
        ({ verdict, Icon, side }) => (
          <button
            key={verdict}
            type="button"
            data-testid={`verdict-${verdict}`}
            disabled={chosen !== undefined}
            onClick={() => {
              setChosen(verdict);
              upload.resolveVerdict(verdict);
            }}
            className={`fixed bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 flex h-[min(28vh,9rem)] w-[min(28vh,9rem)] animate-rise-in items-center justify-center rounded-3xl border-2 transition-colors active:scale-[0.97] motion-reduce:animate-none motion-reduce:transition-none ${side} ${
              chosen === verdict
                ? "border-hud-amber bg-hud-amber text-surface"
                : "border-white/40 bg-surface/70 text-white/90"
            }`}
          >
            <Icon className="h-1/2 w-1/2" strokeWidth={2} />
          </button>
        ),
      )}
    </>
  );
};
