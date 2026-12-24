import { useEffect, useState } from "react";
import { READOUT_INTERVAL_MS } from "@/components/RoundTripIndicator";
import type { DebugSnapshot } from "@/context/DetectionContext";

type ScanIntervalIndicatorProps = {
  /** Latest per-frame diagnostics; polled on the readout tick. */
  getDebug: () => DebugSnapshot;
};

/**
 * Amber pill showing the time between the last two scans, the number that says
 * how often the detector looks at the road. Sits beside the round-trip pill
 * and polls the same way, so the two can be read against each other: the gap
 * between them is the rest the pacing added.
 */
export const ScanIntervalIndicator = ({
  getDebug,
}: ScanIntervalIndicatorProps) => {
  const [intervalMs, setIntervalMs] = useState(() => getDebug().scanIntervalMs);
  useEffect(() => {
    const readout = window.setInterval(() => {
      setIntervalMs(getDebug().scanIntervalMs);
    }, READOUT_INTERVAL_MS);
    return () => window.clearInterval(readout);
  }, [getDebug]);

  // An interval needs two scans; zero would read as back-to-back ones.
  const label =
    intervalMs > 0 ? `INT · ${Math.round(intervalMs)} MS` : "INT · -- MS";
  return (
    <span className="pointer-events-none whitespace-nowrap rounded-full border border-hud-amber/45 px-3 py-0.5 text-[13px] font-semibold tabular-nums tracking-[0.22em] text-hud-amber">
      {label}
    </span>
  );
};
