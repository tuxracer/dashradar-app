import { useEffect, useState } from "react";
import { READOUT_INTERVAL_MS } from "@/components/RoundTripIndicator";
import type { DebugSnapshot } from "@/context/DetectionContext";
import type { RemoteLinkStatus, RemoteLinkStep } from "@/lib/remoteLink";

type RemoteIndicatorProps = {
  /** Latest per-frame diagnostics; polled on the readout tick. */
  getDebug: () => DebugSnapshot;
  /** Where the link to the paired computer stands; polled the same way. */
  getStatus: () => RemoteLinkStatus;
  /** Opens the remote scanning screen, where a failure is explained. */
  onOpen: () => void;
};

/** What the pill says for each step short of scanning remotely. */
const STEP_LABEL: Record<RemoteLinkStep, string> = {
  off: "LOCAL",
  searching: "FINDING HOST",
  connecting: "CONNECTING",
  loading: "HOST LOADING",
  ready: "LINKED",
  failed: "NO LINK",
};

/**
 * Status-bar pill for a paired phone: the step the link is on while it comes
 * up, then where the last frame was actually scanned. REMOTE is read off the
 * reply itself, so a host that is linked but failing frames never shows it.
 * Tapping opens the screen that explains whatever this says.
 */
export const RemoteIndicator = ({
  getDebug,
  getStatus,
  onOpen,
}: RemoteIndicatorProps) => {
  const [remote, setRemote] = useState(() => getDebug().remote);
  const [step, setStep] = useState(() => getStatus().step);
  useEffect(() => {
    const readout = window.setInterval(() => {
      setRemote(getDebug().remote);
      setStep(getStatus().step);
    }, READOUT_INTERVAL_MS);
    return () => window.clearInterval(readout);
  }, [getDebug, getStatus]);

  const scanningRemotely = step === "ready" && remote;
  const tone = scanningRemotely
    ? "border-hud-amber bg-hud-amber text-surface"
    : step === "failed"
      ? "border-white/35 text-white/70 scene-light:border-black/35 scene-light:text-black/70"
      : "border-hud-amber/45 text-hud-amber scene-light:border-hud-amber-deep/45 scene-light:text-hud-amber-deep";
  return (
    // The padding is the touch target, and the status bar passes touches
    // through, so this opts back in.
    <button
      type="button"
      data-testid="remote-indicator"
      onClick={onOpen}
      className="pointer-events-auto -my-3 flex min-h-12 items-center px-3"
    >
      <span
        className={`whitespace-nowrap rounded-full border px-3 py-0.5 text-[13px] font-semibold tracking-[0.22em] ${tone}`}
      >
        {scanningRemotely ? "REMOTE" : STEP_LABEL[step]}
      </span>
    </button>
  );
};
