import { useEffect, useState } from "react";
import { track } from "@vercel/analytics";
import { Check, ChevronLeft } from "lucide-react";
import { LocalNetworkAsk, useLocalNetwork } from "@/components/LocalNetworkAsk";
import { READOUT_INTERVAL_MS } from "@/components/RoundTripIndicator";
import { useDetection } from "@/context/DetectionContext";
import { useSettings } from "@/context/SettingsContext";
import type {
  ConnectionPath,
  RemoteLinkDetails,
  RemoteLinkStatus,
  RemoteScanStages,
} from "@/lib/remoteLink";
import { clearPairing } from "@/lib/remotePairing";
import {
  BYTES_PER_KB,
  FAILURE_HELP,
  FRAME_FORMAT_NAME,
  FRAME_FORMAT_OPTIONS,
  LINK_STAGES,
  ROUTE_NAME,
  STEP_HEADLINE,
  UNPAIR_CONFIRM_MESSAGE,
} from "./consts";

export * from "./consts";

/** How many stages are finished, and which one, if any, an attempt failed at. */
const progress = ({
  step,
  failure,
}: RemoteLinkStatus): { done: number; failedAt: number | undefined } => {
  if (step === "failed") {
    const failedAt = failure ? FAILURE_HELP[failure].stage : 0;
    return { done: failedAt, failedAt };
  }
  const done = { off: 0, searching: 0, connecting: 1, loading: 2, ready: 3 }[
    step
  ];
  return { done, failedAt: undefined };
};

/** Forget the paired computer. The link is pinned at startup, so reload. */
const handleUnpair = () => {
  if (!window.confirm(UNPAIR_CONFIRM_MESSAGE)) {
    return;
  }
  clearPairing();
  track("remote_unpair");
  window.location.reload();
};

/**
 * One answered frame as the rows of its breakdown, in the order the time was
 * spent. The network's row is what the wait for the answer leaves once the
 * computer's own total is taken out, so a host that does not time itself gets
 * one row for both.
 */
const stageRows = ({
  readMs,
  encodeMs,
  requestMs,
  host,
  model,
  finishMs,
}: RemoteScanStages): { label: string; ms: number }[] => [
  { label: "Cut and check the square", ms: readMs },
  { label: "Encode", ms: encodeMs },
  ...(host
    ? [
        { label: "Network, both ways", ms: requestMs - host.totalMs },
        { label: "Decode on the computer", ms: host.decodeMs },
        { label: "Model on the computer", ms: model.inferenceMs },
        {
          label: "Other work on the computer",
          ms: host.totalMs - host.decodeMs - model.inferenceMs,
        },
      ]
    : [{ label: "Network and the computer", ms: requestMs }]),
  { label: "Cutout and saved frame", ms: finishMs },
  {
    label: "Total after capture",
    ms: readMs + encodeMs + requestMs + finishMs,
  },
];

/** The route in one line, such as "direct, across the internet (srflx to srflx, udp, cellular)". */
const pathLine = ({ route, ours, theirs, protocol, network }: ConnectionPath) =>
  `${ROUTE_NAME[route]} (${[`${ours} to ${theirs}`, protocol, network].filter(Boolean).join(", ")})`;

const Detail = ({ label, value }: { label: string; value: string }) => (
  <div className="flex items-baseline justify-between gap-6 py-2">
    <dt className="text-sm font-medium text-white/45">{label}</dt>
    <dd className="text-right font-mono text-sm text-white/85">{value}</dd>
  </div>
);

/**
 * The addresses one side offered. Two devices on the same network should each
 * show an address in the same range; when they do not, that is the answer.
 */
const AddressList = ({
  title,
  addresses,
}: {
  title: string;
  addresses: readonly string[];
}) =>
  addresses.length > 0 && (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] font-semibold tracking-[0.28em] text-white/45">
        {title}
      </span>
      <ul className="flex flex-col font-mono text-sm text-white/85">
        {addresses.map((address) => (
          <li key={address} className="break-all py-1">
            {address}
          </li>
        ))}
      </ul>
    </div>
  );

type RemoteScreenProps = {
  onClose: () => void;
};

/**
 * Where the link to a paired computer stands and, when it is down, why: the
 * stage it reached, what to try, and the raw connection facts underneath.
 * Reached from the status-bar pill and from the developer screen.
 */
export const RemoteScreen = ({ onClose }: RemoteScreenProps) => {
  const { remoteLink, getDebugSnapshot } = useDetection();
  // Read once: scanning is paused while this screen is open, so it cannot change.
  const [lastScan] = useState(getDebugSnapshot);
  const { developerOptions, remoteFrameFormat, setRemoteFrameFormat } =
    useSettings();
  const [link, setLink] = useState<
    { status: RemoteLinkStatus; details: RemoteLinkDetails } | undefined
  >(() =>
    remoteLink
      ? { status: remoteLink.status(), details: remoteLink.details() }
      : undefined,
  );
  const localNetwork = useLocalNetwork(false);
  const [path, setPath] = useState<ConnectionPath>();
  // A readout, so it is sampled on a clock; the link has no change event.
  useEffect(() => {
    if (!remoteLink) {
      return;
    }
    let closed = false;
    const readPath = () => {
      void remoteLink.path().then((next) => {
        // The stats answer late, possibly after the screen has gone.
        if (!closed) {
          setPath(next);
        }
      });
    };
    readPath();
    const readout = window.setInterval(() => {
      setLink({ status: remoteLink.status(), details: remoteLink.details() });
      readPath();
    }, READOUT_INTERVAL_MS);
    return () => {
      closed = true;
      window.clearInterval(readout);
    };
  }, [remoteLink]);

  const { done, failedAt } = link
    ? progress(link.status)
    : { done: 0, failedAt: undefined };
  const failure = link?.status.failure;
  const stages = link?.details.lastScan;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface">
      <div className="flex animate-rise-in items-center gap-6 px-6 pb-4 pt-[max(1.5rem,env(safe-area-inset-top))] motion-reduce:animate-none">
        <button
          type="button"
          data-testid="remote-back"
          onClick={onClose}
          className="flex min-h-14 items-center gap-1 rounded-xl border border-white/25 pl-4 pr-6 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
        >
          <ChevronLeft className="h-5 w-5 shrink-0" strokeWidth={2} />
          BACK
        </button>
        <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
          Remote scanning
        </span>
      </div>

      <div className="flex flex-1 flex-col overflow-y-auto px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 py-2">
          {!link ? (
            <p className="text-base font-medium text-white/60">
              Not paired. Open dashradar.app/host on a computer, then point this
              phone&apos;s camera at the code it shows.
            </p>
          ) : (
            <>
              <p
                // Keyed so each new step swaps in, which is what says it moved.
                key={link.status.step}
                data-testid="remote-headline"
                className={`animate-swap-in text-2xl font-semibold tracking-[0.04em] motion-reduce:animate-none ${
                  link.status.step === "failed"
                    ? "text-white/90"
                    : "text-hud-amber"
                }`}
              >
                {developerOptions
                  ? STEP_HEADLINE[link.status.step]
                  : "Off while developer options are off"}
              </p>

              <LocalNetworkAsk state={localNetwork} />

              <ol className="flex flex-col divide-y divide-white/10">
                {LINK_STAGES.map((stage, index) => {
                  const finished = index < done;
                  const failed = index === failedAt;
                  const current = !failed && index === done;
                  return (
                    <li
                      key={stage}
                      className="flex min-h-14 items-center gap-4 py-3"
                    >
                      <span
                        className={`flex size-7 shrink-0 items-center justify-center rounded-full border text-sm font-bold ${
                          finished
                            ? "border-hud-amber bg-hud-amber text-surface"
                            : current
                              ? "border-hud-amber text-hud-amber"
                              : "border-white/25 text-white/45"
                        }`}
                      >
                        {finished ? (
                          <Check className="h-4 w-4" strokeWidth={3} />
                        ) : (
                          index + 1
                        )}
                      </span>
                      <span
                        className={`text-lg font-semibold tracking-[0.06em] ${
                          finished || current
                            ? "text-white/90"
                            : "text-white/45"
                        }`}
                      >
                        {stage}
                      </span>
                      {failed && (
                        <span className="ml-auto text-sm font-semibold tracking-[0.18em] text-white/70">
                          FAILED
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>

              {failure && (
                <p
                  data-testid="remote-help"
                  className="animate-rise-in text-base font-medium text-white/70 motion-reduce:animate-none"
                >
                  {FAILURE_HELP[failure].text} Meanwhile every frame is scanned
                  on this phone, and the link keeps trying.
                </p>
              )}

              <div className="flex flex-col gap-3">
                <span className="flex flex-col gap-1">
                  <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
                    Frame format
                  </span>
                  <span className="text-sm font-medium text-white/45">
                    Sets how each frame is encoded for the computer.
                  </span>
                </span>
                <div className="flex gap-2">
                  {FRAME_FORMAT_OPTIONS.map(({ format, label }) => (
                    <button
                      key={format}
                      type="button"
                      onClick={() => {
                        if (format !== remoteFrameFormat) {
                          track("remote_frame_format", { format });
                          setRemoteFrameFormat(format);
                        }
                      }}
                      className={`h-14 flex-1 rounded-xl text-base font-semibold tracking-[0.12em] transition-colors motion-reduce:transition-none ${
                        remoteFrameFormat === format
                          ? "bg-hud-amber text-surface"
                          : "bg-white/10 text-white/70"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {stages && (
                <div className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold tracking-[0.28em] text-white/45">
                    LAST FRAME THE COMPUTER SCANNED
                  </span>
                  <dl
                    data-testid="remote-stages"
                    className="flex flex-col divide-y divide-white/10"
                  >
                    <Detail
                      label="Frame sent"
                      value={`${FRAME_FORMAT_NAME[stages.format]}, ${Math.round(stages.bytes / BYTES_PER_KB)} kB`}
                    />
                    {lastScan.remote && (
                      <Detail
                        label="Capture"
                        value={`${Math.round(lastScan.captureMs)} ms`}
                      />
                    )}
                    {stageRows(stages).map(({ label, ms }) => (
                      <Detail
                        key={label}
                        label={label}
                        value={`${Math.round(ms)} ms`}
                      />
                    ))}
                  </dl>
                </div>
              )}

              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold tracking-[0.28em] text-white/45">
                  CONNECTION DETAILS
                </span>
                <dl className="flex flex-col divide-y divide-white/10">
                  <Detail
                    label="Last frame scanned"
                    value={
                      lastScan.roundTripMs === 0
                        ? "none yet"
                        : `${lastScan.remote ? "on the computer" : "on this phone"}, ${Math.round(lastScan.roundTripMs)} ms`
                    }
                  />
                  <Detail
                    label="Last frame sent"
                    value={
                      link.details.lastFrame
                        ? `${link.details.lastFrame.type.replace("image/", "")}, ${Math.round(link.details.lastFrame.bytes / BYTES_PER_KB)} kB, ${Math.round(link.details.lastFrame.encodeMs)} ms to encode`
                        : "none yet"
                    }
                  />
                  <Detail
                    label="Connection path"
                    value={path ? pathLine(path) : "not connected"}
                  />
                  <Detail
                    label="Connection round trip"
                    value={
                      path?.roundTripMs === undefined
                        ? "not measured"
                        : `${Math.round(path.roundTripMs)} ms`
                    }
                  />
                  <Detail
                    label="Last error"
                    value={
                      link.details.roomError ?? link.details.hostError ?? "none"
                    }
                  />
                  <Detail
                    label="Local network permission"
                    value={localNetwork ?? "checking"}
                  />
                  <Detail
                    label="Connection attempts"
                    value={`${link.details.ice.attempts}, ${link.details.ice.connectedAttempts} connected`}
                  />
                  <Detail
                    label="Latest attempt"
                    value={
                      link.details.ice.states.join(" → ") || "not attempted"
                    }
                  />
                  <Detail
                    label="This phone offered"
                    value={link.details.ice.ours}
                  />
                  <Detail
                    label="The computer offered"
                    value={link.details.ice.theirs}
                  />
                  <Detail
                    label="Frames scanned here instead"
                    value={`${link.details.failedScans}`}
                  />
                </dl>
              </div>

              <AddressList
                title="THIS PHONE'S ADDRESSES"
                addresses={link.details.ice.ourAddresses}
              />
              <AddressList
                title="THE COMPUTER'S ADDRESSES"
                addresses={link.details.ice.theirAddresses}
              />

              <button
                type="button"
                data-testid="remote-unpair"
                onClick={handleUnpair}
                className="min-h-14 self-start rounded-xl border border-white/25 px-6 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
              >
                UNPAIR
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
