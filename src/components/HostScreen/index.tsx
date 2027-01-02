import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { HostRecording } from "@/components/HostRecording";
import { LocalNetworkAsk, useLocalNetwork } from "@/components/LocalNetworkAsk";
import {
  Detail,
  PathDetails,
  StageDetails,
  VideoDetails,
} from "@/components/RemoteReadout";
import { LockedTarget } from "@/components/ShareTarget";
import { WORDMARK } from "@/lib/branding";
import { createDetectionWorker } from "@/lib/detectionWorker";
import { qrPath } from "@/lib/qrPath";
import { createRemoteHost } from "@/lib/remoteHost";
import { BUILD_LABEL_LENGTH, iceDetails } from "@/lib/remoteLink";
import type { RemoteHostSnapshot } from "@/lib/remoteHost";
import { hostPairing, pairingUrl } from "@/lib/remotePairing";
import { screenWakeLock } from "@/lib/wakeLock";

/** What the model is doing, as the one line under the link's state. */
const modelLine = ({
  model,
  modelName,
  progress,
  error,
}: RemoteHostSnapshot): string => {
  if (model === "idle") {
    return "Loads the model the phone asks for.";
  }
  if (model === "error") {
    return `Could not run ${modelName ?? "the model"}: ${error ?? "unknown"}.`;
  }
  if (model === "loading") {
    return progress === undefined
      ? `Loading ${modelName ?? "the model"}.`
      : `Downloading ${modelName ?? "the model"}, ${Math.round(progress * 100)}%.`;
  }
  return `Running ${modelName ?? "the model"}.`;
};

/**
 * The whole page in host mode: this computer scans frames for the phone that
 * pairs with the QR code shown here. No camera and no detector UI, only the
 * pairing code and whether a phone is being served.
 */
export const HostScreen = () => {
  const [pairing] = useState(hostPairing);
  const [host] = useState(() =>
    createRemoteHost({ pairing, createWorker: createDetectionWorker }),
  );
  const snapshot = useSyncExternalStore(host.subscribe, host.getSnapshot);
  const qr = useMemo(
    () => qrPath(pairingUrl(window.location.origin, pairing)),
    [pairing],
  );

  useEffect(() => host.start(), [host]);

  // The host owns the element its scans are cut from; this page only shows it.
  const videoSlot = useRef<HTMLDivElement>(null);
  const { videoElement } = snapshot;
  useEffect(() => {
    const slot = videoSlot.current;
    if (!slot || !videoElement) {
      return;
    }
    slot.replaceChildren(videoElement);
    return () => {
      slot.replaceChildren();
    };
  }, [videoElement]);

  // A sleeping computer stops answering, and the phone is driving on it.
  useEffect(() => {
    const lock = screenWakeLock().subscribe();
    return () => {
      lock.unsubscribe();
    };
  }, []);

  // Asked for at once: a host exists only to be reached over this network.
  const localNetwork = useLocalNetwork(true);
  // Read at render: the snapshot republishes whenever the link reports an error.
  const ice = iceDetails();
  const connected = snapshot.peers > 0;
  const serving = connected && snapshot.model === "ready";

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-10 bg-surface px-8 py-12 text-white">
      <span className="text-[13px] font-semibold tracking-[0.34em] text-white/85">
        {WORDMARK} · REMOTE HOST · {__COMMIT_SHA__.slice(0, BUILD_LABEL_LENGTH)}
      </span>
      <div className="flex flex-wrap items-center justify-center gap-x-16 gap-y-10">
        <div className="flex flex-col items-center gap-5">
          <span className="text-[11px] font-semibold tracking-[0.28em] text-hud-amber">
            SCAN TO PAIR
          </span>
          <LockedTarget>
            <div className="rounded-2xl bg-white p-3">
              <svg
                viewBox={`0 0 ${qr.size} ${qr.size}`}
                shapeRendering="crispEdges"
                className="size-56"
              >
                <path stroke="#0b0a10" strokeWidth={1} d={qr.path} />
              </svg>
            </div>
          </LockedTarget>
        </div>
        <div className="flex max-w-sm flex-col gap-6">
          <div className="flex flex-col gap-1">
            <span
              className={`text-4xl font-bold tracking-[0.12em] ${serving ? "text-hud-amber" : "text-white/90"}`}
            >
              {serving
                ? "SCANNING"
                : connected
                  ? "PHONE CONNECTED"
                  : "WAITING FOR PHONE"}
            </span>
            <span className="text-base font-medium text-white/60">
              {modelLine(snapshot)}
            </span>
            {snapshot.linkError && (
              <div className="flex flex-col gap-2 text-sm font-medium text-hud-amber">
                <span className="text-base">Link: {snapshot.linkError}</span>
                <span>
                  {ice.attempts} attempts, {ice.connectedAttempts} connected.
                  Latest: {ice.states.join(" → ") || "not attempted"}
                </span>
                <span>
                  Local network permission: {localNetwork ?? "checking"}
                </span>
                <span className="break-all font-mono text-white/70">
                  This computer: {ice.ourAddresses.join(", ") || "none"}
                </span>
                <span className="break-all font-mono text-white/70">
                  The phone: {ice.theirAddresses.join(", ") || "none"}
                </span>
              </div>
            )}
          </div>
          <LocalNetworkAsk state={localNetwork} />
          <dl className="grid grid-cols-2 gap-x-8 gap-y-1 tabular-nums">
            <dt className="text-[11px] font-semibold tracking-[0.28em] text-white/45">
              FRAMES
            </dt>
            <dt className="text-[11px] font-semibold tracking-[0.28em] text-white/45">
              MODEL TIME
            </dt>
            <dd className="text-2xl font-semibold text-white/90">
              {snapshot.scans}
            </dd>
            <dd className="text-2xl font-semibold text-white/90">
              {snapshot.scans > 0
                ? `${Math.round(snapshot.inferenceMs)} ms`
                : "--"}
            </dd>
          </dl>
          <div
            ref={videoSlot}
            className={
              videoElement ? "[&>video]:w-full [&>video]:rounded-xl" : "hidden"
            }
          />
          {connected && (
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold tracking-[0.28em] text-white/45">
                {videoElement
                  ? "VIDEO FROM THE PHONE"
                  : snapshot.stages
                    ? "LAST FRAME SCANNED"
                    : "CONNECTION"}
              </span>
              <dl
                data-testid="host-stages"
                className="flex flex-col divide-y divide-white/10"
              >
                {videoElement && (
                  <>
                    <VideoDetails
                      label="Video arriving"
                      video={snapshot.video}
                    />
                    <Detail
                      label="Scans of the video"
                      value={`${Math.round(snapshot.video?.scansPerSecond ?? 0)} a second`}
                    />
                  </>
                )}
                {!videoElement && snapshot.stages && (
                  <StageDetails stages={snapshot.stages} />
                )}
                {snapshot.network && (
                  <Detail
                    label={`Network, last ${snapshot.network.frames} frames`}
                    value={`${Math.round(snapshot.network.median)} ms typical, ${Math.round(snapshot.network.least)} to ${Math.round(snapshot.network.most)}`}
                  />
                )}
                <PathDetails path={snapshot.path} />
              </dl>
            </div>
          )}
          <HostRecording
            videoElement={videoElement}
            videoStream={snapshot.videoStream}
            onRecording={host.setRecording}
          />
          <p className="text-sm font-medium text-white/45">
            Point the phone&apos;s camera at the code, then keep this tab in
            front and this computer awake. The phone scans on its own whenever
            it cannot reach this one.
          </p>
        </div>
      </div>
    </main>
  );
};
