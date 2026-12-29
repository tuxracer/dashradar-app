import { useEffect, useState } from "react";
import { READOUT_INTERVAL_MS } from "@/components/RoundTripIndicator";
import type { DebugSnapshot } from "@/context/DetectionContext";

type RemoteIndicatorProps = {
  /** Latest per-frame diagnostics; polled on the readout tick. */
  getDebug: () => DebugSnapshot;
};

/**
 * Status-bar pill saying where the last frame was scanned: REMOTE on the
 * paired computer, LOCAL on this phone. Read off the reply itself, not the
 * link's state, so a host that is connected but failing frames shows LOCAL.
 */
export const RemoteIndicator = ({ getDebug }: RemoteIndicatorProps) => {
  const [remote, setRemote] = useState(() => getDebug().remote);
  useEffect(() => {
    const readout = window.setInterval(() => {
      setRemote(getDebug().remote);
    }, READOUT_INTERVAL_MS);
    return () => window.clearInterval(readout);
  }, [getDebug]);

  return (
    <span
      className={`pointer-events-none whitespace-nowrap rounded-full border px-3 py-0.5 text-[13px] font-semibold tracking-[0.22em] ${
        remote
          ? "border-hud-amber bg-hud-amber text-surface"
          : "border-hud-amber/45 text-hud-amber"
      }`}
    >
      {remote ? "REMOTE" : "LOCAL"}
    </span>
  );
};
