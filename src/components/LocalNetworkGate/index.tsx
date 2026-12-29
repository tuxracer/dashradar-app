import { useState } from "react";
import { LocalNetworkAsk, useLocalNetwork } from "@/components/LocalNetworkAsk";
import { useDetection } from "@/context/DetectionContext";

/**
 * Stops a paired phone at the local network permission before anything else,
 * and asks for it on the spot. Without it the phone finds its computer and
 * never connects, with nothing on the glass to say why. Skippable, since the
 * phone scans on its own either way, and gone once the browser has an answer.
 */
export const LocalNetworkGate = () => {
  const { remotePaired } = useDetection();
  const state = useLocalNetwork(remotePaired);
  const [skipped, setSkipped] = useState(false);

  if (!remotePaired || skipped || (state !== "prompt" && state !== "denied")) {
    return null;
  }
  return (
    <div
      data-testid="local-network-gate"
      className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-6 bg-surface px-6 py-[max(1.5rem,env(safe-area-inset-top))]"
    >
      <span className="text-[11px] font-semibold tracking-[0.28em] text-hud-amber">
        PAIRED COMPUTER
      </span>
      <div className="w-full max-w-md">
        <LocalNetworkAsk state={state} />
      </div>
      <button
        type="button"
        onClick={() => setSkipped(true)}
        className="min-h-14 rounded-xl border border-white/25 px-6 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
      >
        SCAN ON THIS PHONE FOR NOW
      </button>
    </div>
  );
};
