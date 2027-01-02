import { track } from "@vercel/analytics";
import { joinRoom } from "trystero";
import type { Room } from "trystero";
import { isNumber, isPlainObject, isString } from "remeda";
import type { DetectionModel } from "@/lib/detectionModels";
import type { RemotePairing } from "@/lib/remotePairing";
import { INPUT_SIZE } from "@/workers/detection/consts";
import type { FramePoint } from "@/workers/detection/inference";
import {
  ACTION_ERROR_KINDS,
  BITS_PER_BYTE,
  BITS_PER_MEGABIT,
  FRAME_AGE_MAX_MS,
  FRAME_PIECE_BYTES,
  HELLO_ACTION,
  ICE_ATTEMPTS_KEPT,
  LOCAL_NETWORK_PERMISSIONS,
  LOCAL_NETWORK_PROBE_ADDRESS,
  FRAME_MIDDLE,
  MS_PER_SECOND,
  PIECE_ACTION,
  PRIVATE_IPV4,
  REMOTE_APP_ID,
  REMOTE_SCAN_TIMEOUT_MS,
  RESULT_ACTION,
  SCAN_ACTION,
  SENDER_RETRY_MS,
  STATUS_ACTION,
  VIDEO_MAX_BITRATE,
  VIDEO_MAX_FRAME_RATE,
  VIDEO_RESULT_MAX_AGE_MS,
  VIDEO_STATS_MIN_GAP_MS,
  WATCH_ACTION,
  WATCH_KEEP_MS,
} from "./consts";
import type {
  ConnectionPath,
  IceDetails,
  RemoteClient,
  RemoteHello,
  RemoteHostTiming,
  RemoteLinkDetails,
  RemoteLinkFacts,
  RemoteLinkStatus,
  RemotePieceMeta,
  RemoteScanMeta,
  RemoteVideoResult,
  RemoteWatch,
  VideoStats,
} from "./types";
import {
  isRemoteHostStatus,
  isRemoteScanError,
  isRemoteScanReply,
  isRemoteVideoResult,
  RemoteScanError,
} from "./types";

export * from "./consts";
export * from "./types";

/**
 * One line per candidate kind seen in ICE candidate strings, such as
 * "host×2 mdns×1 srflx×1". A host candidate whose address is a `.local` name is
 * counted as mdns: the browser hid the real address, and the other side can
 * only use it if it can resolve that name.
 */
export const summarizeCandidates = (candidates: readonly string[]): string => {
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    const fields = candidate.trim().split(/\s+/);
    const type = fields[fields.indexOf("typ") + 1];
    if (fields.indexOf("typ") < 0 || !type) {
      continue;
    }
    const kind =
      type === "host" && (fields[4] ?? "").endsWith(".local") ? "mdns" : type;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return counts.size === 0
    ? "none"
    : [...counts].map(([kind, count]) => `${kind}×${count}`).join(" ");
};

/** Candidate lines inside a session description. */
const sdpCandidates = (sdp: string | undefined): string[] =>
  (sdp ?? "")
    .split(/\r?\n/)
    .filter((line) => line.startsWith("a=candidate:"))
    .map((line) => line.slice(2));

/**
 * The address and kind of each candidate, one per distinct pair, such as
 * "192.168.1.20 host". Shown only on this device's own screen.
 */
export const candidateAddresses = (candidates: Iterable<string>): string[] => {
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const fields = candidate.trim().split(/\s+/);
    const type = fields[fields.indexOf("typ") + 1];
    if (fields.indexOf("typ") >= 0 && type && fields[4]) {
      seen.add(`${fields[4]} ${type}`);
    }
  }
  return [...seen];
};

/** One RTCPeerConnection's side of the story. */
type IceAttempt = {
  local: string[];
  remote: string[];
  /** Every iceConnectionState it passed through, in order. */
  states: string[];
};

/**
 * Connections on this page that got as far as hearing from the other side,
 * oldest first. Trystero prepares spare connections ahead of need, so only one
 * given a remote description is a real attempt. A failed connection reports
 * nothing else about why, and what each side offered is what separates a
 * blocked local network from a network that needs a relay.
 */
const attempts: IceAttempt[] = [];

/** What is known about the connection attempts so far. */
export const iceDetails = (): IceDetails => {
  const latest = attempts[attempts.length - 1];
  return {
    attempts: attempts.length,
    connectedAttempts: attempts.filter(({ states }) =>
      states.some((state) => state === "connected" || state === "completed"),
    ).length,
    states: latest?.states ?? [],
    ours: summarizeCandidates(latest?.local ?? []),
    theirs: summarizeCandidates(latest?.remote ?? []),
    ourAddresses: candidateAddresses(latest?.local ?? []),
    theirAddresses: candidateAddresses(latest?.remote ?? []),
  };
};

/** The latest attempt's current iceConnectionState; undefined before any. */
const currentIceState = (): string | undefined => {
  const states = attempts[attempts.length - 1]?.states;
  return states?.[states.length - 1];
};

/**
 * Where a link stands, from what the client knows. Ordered from the furthest
 * step back, so a host that answered outranks an older failed attempt.
 */
export const remoteLinkStatus = ({
  joined,
  hostReady,
  hostState,
  peers,
  roomError,
  iceState,
}: RemoteLinkFacts): RemoteLinkStatus => {
  if (!joined) {
    return { step: "off" };
  }
  if (hostReady) {
    return { step: "ready" };
  }
  if (peers > 0) {
    if (hostState === "error") {
      return { step: "failed", failure: "host" };
    }
    return { step: hostState === "loading" ? "loading" : "connecting" };
  }
  if (roomError === "relay-failed") {
    return { step: "failed", failure: "relay" };
  }
  if (iceState === "new" || iceState === "checking") {
    return { step: "connecting" };
  }
  if (roomError !== undefined || iceState === "failed") {
    return { step: "failed", failure: "connect" };
  }
  return { step: "searching" };
};

/** The latest connection to hear from the other side, which is the one in use. */
let latestConnection: RTCPeerConnection | undefined;

const rememberConnection = (connection: RTCPeerConnection): void => {
  latestConnection = connection;
};

/**
 * Read the route in use out of a connection's stats entries: the candidate
 * pair its transport selected, and the two candidates that pair names. A relay
 * at either end makes it relayed, and it is local when both ends use their own
 * address or the other end's is a private one, which also covers the
 * peer-reflexive candidates two devices on one network often settle on.
 */
export const connectionPathFrom = (
  stats: readonly unknown[],
): ConnectionPath | undefined => {
  const entries = stats.filter(isPlainObject);
  const byId = (id: unknown) => entries.find((entry) => entry.id === id);
  const selected = entries.find(
    (entry) =>
      entry.type === "transport" && isString(entry.selectedCandidatePairId),
  )?.selectedCandidatePairId;
  // Firefox has no transport entry and marks the pair itself.
  const pair =
    byId(selected) ??
    entries.find(
      (entry) => entry.type === "candidate-pair" && entry.selected === true,
    );
  const local = byId(pair?.localCandidateId);
  const remote = byId(pair?.remoteCandidateId);
  if (!pair || !isString(local?.candidateType)) {
    return undefined;
  }
  const ours = local.candidateType;
  const theirs = isString(remote?.candidateType)
    ? remote.candidateType
    : "unknown";
  const sameNetwork =
    (ours === "host" && theirs === "host") ||
    (isString(remote?.address) && PRIVATE_IPV4.test(remote.address));
  return {
    route:
      ours === "relay" || theirs === "relay"
        ? "relay"
        : sameNetwork
          ? "local"
          : "internet",
    ours,
    theirs,
    protocol: isString(local.protocol) ? local.protocol : undefined,
    // Chromium answers "unknown" where it will not say, which tells nobody anything.
    network:
      isString(local.networkType) && local.networkType !== "unknown"
        ? local.networkType
        : undefined,
    roundTripMs: isNumber(pair.currentRoundTripTime)
      ? pair.currentRoundTripTime * MS_PER_SECOND
      : undefined,
  };
};

/** The route the open connection is using; undefined while there is none. */
export const readConnectionPath = async (): Promise<
  ConnectionPath | undefined
> => {
  if (latestConnection?.connectionState !== "connected") {
    return undefined;
  }
  try {
    const report = await latestConnection.getStats();
    const stats: unknown[] = [];
    report.forEach((entry: unknown) => stats.push(entry));
    return connectionPathFrom(stats);
  } catch {
    // Closed while it was being read.
    return undefined;
  }
};

/** The last sample of a video's byte count, which a bitrate is measured from. */
let lastVideoSample:
  | { bytes: number; at: number; rate: number | undefined }
  | undefined;

/**
 * Read a video stream's size, frame rate and bitrate out of a connection's
 * stats entries. `kind` picks the sending or the receiving side's entry, and
 * `previous` is the byte count the bitrate is measured from.
 */
export const videoStatsFrom = (
  stats: readonly unknown[],
  kind: "outbound-rtp" | "inbound-rtp",
  previous: { bytes: number; at: number } | undefined,
  now: number,
): { stats: VideoStats; bytes: number } | undefined => {
  const entry = stats
    .filter(isPlainObject)
    .find((candidate) => candidate.type === kind && candidate.kind === "video");
  if (!entry || !isNumber(entry.frameWidth) || !isNumber(entry.frameHeight)) {
    return undefined;
  }
  const counted =
    kind === "outbound-rtp" ? entry.bytesSent : entry.bytesReceived;
  const bytes = isNumber(counted) ? counted : 0;
  const seconds = previous ? (now - previous.at) / MS_PER_SECOND : 0;
  return {
    bytes,
    stats: {
      width: entry.frameWidth,
      height: entry.frameHeight,
      framesPerSecond: isNumber(entry.framesPerSecond)
        ? entry.framesPerSecond
        : undefined,
      megabitsPerSecond:
        previous && seconds > 0
          ? ((bytes - previous.bytes) * BITS_PER_BYTE) /
            seconds /
            BITS_PER_MEGABIT
          : undefined,
      limitedBy:
        isString(entry.qualityLimitationReason) &&
        entry.qualityLimitationReason !== "none"
          ? entry.qualityLimitationReason
          : undefined,
    },
  };
};

/** What the video stream on the open connection is carrying, sent or received. */
export const readVideoStats = async (
  kind: "outbound-rtp" | "inbound-rtp",
): Promise<VideoStats | undefined> => {
  if (latestConnection?.connectionState !== "connected") {
    return undefined;
  }
  try {
    const report = await latestConnection.getStats();
    const entries: unknown[] = [];
    report.forEach((entry: unknown) => entries.push(entry));
    const now = performance.now();
    const read = videoStatsFrom(entries, kind, lastVideoSample, now);
    if (!read) {
      lastVideoSample = undefined;
      return undefined;
    }
    // Sampled too soon after the last, the bitrate would be measured over
    // almost nothing, so the last one stands.
    if (lastVideoSample && now - lastVideoSample.at < VIDEO_STATS_MIN_GAP_MS) {
      return { ...read.stats, megabitsPerSecond: lastVideoSample.rate };
    }
    lastVideoSample = {
      bytes: read.bytes,
      at: now,
      rate: read.stats.megabitsPerSecond,
    };
    return read.stats;
  } catch {
    return undefined;
  }
};

/**
 * Tell the encoder of a track this page is sending how to treat it: scaled
 * down by a whole number to the smallest size that still holds the model's
 * input, at a capped bitrate and frame rate, and giving up frames before
 * pixels when the link is short, since a scan needs every pixel of the square
 * and can do without a frame. Returns false while the sender is not ready.
 */
const configureVideoSender = (track: MediaStreamTrack): boolean => {
  const sender = latestConnection
    ?.getSenders()
    .find((candidate) => candidate.track === track);
  if (!sender) {
    return false;
  }
  const parameters = sender.getParameters();
  const [encoding] = parameters.encodings;
  const { width, height } = track.getSettings();
  if (!encoding || !width || !height) {
    return false;
  }
  encoding.scaleResolutionDownBy = Math.max(
    1,
    Math.floor(Math.min(width, height) / INPUT_SIZE),
  );
  encoding.maxBitrate = VIDEO_MAX_BITRATE;
  encoding.maxFramerate = VIDEO_MAX_FRAME_RATE;
  parameters.degradationPreference = "maintain-resolution";
  sender.setParameters(parameters).catch(() => undefined);
  return true;
};

/**
 * Ask the browser to show received video as soon as it arrives. It buffers
 * frames to smooth playback, which is delay a scan has no use for.
 */
export const preferFreshVideo = (): void => {
  latestConnection?.getReceivers().forEach((receiver) => {
    if (receiver.track.kind === "video") {
      // Newer than the DOM typings, and ignored where unknown.
      Object.assign(receiver, { jitterBufferTarget: 0, playoutDelayHint: 0 });
    }
  });
};

/** Names one full-height square of the frame by where its center sits. */
export const viewKey = (center: FramePoint | undefined): string =>
  `${center?.x ?? FRAME_MIDDLE}:${center?.y ?? FRAME_MIDDLE}`;

/**
 * Where results a host pushes wait for the scans that will use them. A result
 * is handed out once, to the scan already waiting for its square or else the
 * next to ask, and one that has sat longer than `maxAgeMs` is dropped so a
 * scan is never answered with a picture of the road from well before it.
 */
/**
 * How old a video frame is now, from what the browser reported when it showed
 * it: since the phone captured it where that is known and believable, else
 * since it arrived. Empty when neither is.
 */
export const frameAgeFrom = (
  frame: { captureTime?: number; receiveTime?: number } | undefined,
  now: number,
): Partial<Pick<RemoteHostTiming, "frameAgeMs" | "frameAgeFrom">> => {
  const believable = (at: number | undefined): at is number =>
    at !== undefined && now - at >= 0 && now - at <= FRAME_AGE_MAX_MS;
  if (believable(frame?.captureTime)) {
    return { frameAgeMs: now - frame.captureTime, frameAgeFrom: "capture" };
  }
  if (believable(frame?.receiveTime)) {
    return { frameAgeMs: now - frame.receiveTime, frameAgeFrom: "arrival" };
  }
  return {};
};

/**
 * How old a video answer was when the phone's scan used it: the frame's age
 * as its answer left the host, the trip back, and the wait on the phone. The
 * trips are half the connection's round trip each, so this is an estimate. A
 * frame aged only from its arrival at the host has the trip out added too, and
 * still leaves out the phone's encoding.
 */
export const answerAgeMs = ({
  host,
  heldMs = 0,
  roundTripMs,
}: {
  host: RemoteHostTiming | undefined;
  heldMs?: number;
  roundTripMs: number | undefined;
}): number | undefined => {
  if (host?.frameAgeMs === undefined || roundTripMs === undefined) {
    return undefined;
  }
  const trips = host.frameAgeFrom === "arrival" ? 2 : 1;
  return host.frameAgeMs + (trips * roundTripMs) / 2 + heldMs;
};

export const createResultInbox = <Result>({
  maxAgeMs,
  timeoutMs,
  now = () => performance.now(),
}: {
  maxAgeMs: number;
  timeoutMs: number;
  now?: () => number;
}) => {
  const held = new Map<string, { result: Result; at: number }>();
  const waiting = new Map<
    string,
    { resolve: (result: Result) => void; reject: (error: Error) => void }
  >();
  return {
    offer: (key: string, result: Result): void => {
      const waiter = waiting.get(key);
      if (waiter) {
        waiting.delete(key);
        waiter.resolve(result);
        return;
      }
      held.set(key, { result, at: now() });
    },
    /** The square's next result. Rejects after `timeoutMs`, or when a second scan asks for the same square. */
    take: (key: string): Promise<Result> => {
      const ready = held.get(key);
      held.delete(key);
      if (ready && now() - ready.at <= maxAgeMs) {
        return Promise.resolve(ready.result);
      }
      waiting.get(key)?.reject(new RemoteScanError("NO_VIDEO"));
      return new Promise<Result>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (waiting.get(key) === waiter) {
            waiting.delete(key);
          }
          reject(new RemoteScanError("NO_VIDEO"));
        }, timeoutMs);
        const waiter = {
          resolve: (result: Result) => {
            clearTimeout(timer);
            resolve(result);
          },
          reject: (error: Error) => {
            clearTimeout(timer);
            reject(error);
          },
        };
        waiting.set(key, waiter);
      });
    },
    /** Drop everything held and fail every scan still waiting. */
    clear: (): void => {
      held.clear();
      const failed = [...waiting.values()];
      waiting.clear();
      failed.forEach(({ reject }) => {
        reject(new RemoteScanError("NO_VIDEO"));
      });
    },
  };
};

/**
 * RTCPeerConnection that records into `attempts`. Built on demand, since the
 * class it extends does not exist where the tests run.
 */
const recordingPeerConnection = (): typeof RTCPeerConnection =>
  class extends RTCPeerConnection {
    readonly attempt: IceAttempt = { local: [], remote: [], states: [] };

    constructor(configuration?: RTCConfiguration) {
      super(configuration);
      this.addEventListener("icecandidate", ({ candidate }) => {
        if (candidate?.candidate) {
          this.attempt.local.push(candidate.candidate);
        }
      });
      this.addEventListener("iceconnectionstatechange", () => {
        this.attempt.states.push(this.iceConnectionState);
      });
    }

    override setRemoteDescription(
      description: RTCSessionDescriptionInit,
    ): Promise<void> {
      if (!attempts.includes(this.attempt)) {
        attempts.push(this.attempt);
        if (attempts.length > ICE_ATTEMPTS_KEPT) {
          attempts.shift();
        }
      }
      rememberConnection(this);
      this.attempt.remote.push(...sdpCandidates(description.sdp));
      return super.setRemoteDescription(description);
    }

    override addIceCandidate(
      candidate?: RTCIceCandidateInit | null,
    ): Promise<void> {
      if (candidate?.candidate) {
        this.attempt.remote.push(candidate.candidate);
      }
      return super.addIceCandidate(candidate);
    }
  };

/** The browser's local network permission, under whichever name it knows. */
const queryLocalNetwork = async (): Promise<PermissionStatus | undefined> => {
  for (const name of LOCAL_NETWORK_PERMISSIONS) {
    try {
      // The name is newer than the DOM typings, and a browser that does not
      // know it rejects, which is what moves on to the next one.
      return await navigator.permissions.query(
        Object.assign({}, { name }) as PermissionDescriptor,
      );
    } catch {
      continue;
    }
  }
  return undefined;
};

/**
 * Report whether the browser lets this page reach the local network, now and
 * on every change: "granted", "prompt", "denied", or "not reported" where the
 * browser has no such permission. Returns the function that stops it.
 */
export const watchLocalNetwork = (
  onState: (state: string) => void,
): (() => void) => {
  let cancelled = false;
  let watched: PermissionStatus | undefined;
  const report = () => {
    if (!cancelled) {
      onState(watched?.state ?? "not reported");
    }
  };
  void queryLocalNetwork().then((status) => {
    // Stopped while the query was out: nothing to report and nothing to watch.
    if (cancelled) {
      return;
    }
    watched = status;
    watched?.addEventListener("change", report);
    report();
  });
  return () => {
    cancelled = true;
    watched?.removeEventListener("change", report);
  };
};

/**
 * The first private IPv4 address among offered addresses ("192.168.1.20 host"),
 * which is the other device as this network sees it.
 */
export const privateAddress = (
  addresses: readonly string[],
): string | undefined =>
  addresses
    .map((entry) => entry.split(" ")[0])
    .find((address) => PRIVATE_IPV4.test(address));

/**
 * Make the browser ask for the local network permission, by attempting the one
 * kind of request that needs it: a fetch to an address on a private network.
 * The paired device's address when one is known, since that is the device this
 * is for. The request is expected to fail or go unanswered; only the question
 * it raises matters, and `watchLocalNetwork` reports the answer.
 */
export const requestLocalNetwork = (): void => {
  const { theirAddresses, ourAddresses } = iceDetails();
  const address =
    privateAddress(theirAddresses) ??
    privateAddress(ourAddresses) ??
    LOCAL_NETWORK_PROBE_ADDRESS;
  fetch(
    `http://${address}/`,
    // Declaring the target as local is what lets an https page make this
    // request at all; the field is newer than the DOM typings.
    Object.assign(
      {},
      { mode: "no-cors", targetAddressSpace: "local" },
    ) as RequestInit,
  ).catch(() => undefined);
};

/**
 * Join the room a pairing names. The relays only introduce the two sides, and
 * the secret encrypts that introduction; frames travel peer to peer. Identities
 * are throwaway because the pairing, not a keypair, is what says who may join.
 */
export const joinPairedRoom = (pairing: RemotePairing): Room =>
  joinRoom(
    {
      appId: REMOTE_APP_ID,
      password: pairing.secret,
      identity: "none",
      rtcPolyfill: recordingPeerConnection(),
    },
    pairing.room,
  );

/**
 * Cut a frame into pieces of at most `size` bytes, in order. Always at least
 * one piece, so a frame that already fits is sent exactly as it was.
 */
export const splitFrame = (bytes: Uint8Array, size: number): Uint8Array[] => {
  const pieces: Uint8Array[] = [];
  for (let start = 0; start < bytes.byteLength; start += size) {
    pieces.push(bytes.subarray(start, start + size));
  }
  return pieces.length > 0 ? pieces : [bytes];
};

/** Put a frame's pieces back together, in the order given. */
export const joinFrame = (
  pieces: readonly Uint8Array[],
): Uint8Array<ArrayBuffer> => {
  const whole = new Uint8Array(
    pieces.reduce((total, piece) => total + piece.byteLength, 0),
  );
  let offset = 0;
  for (const piece of pieces) {
    whole.set(piece, offset);
    offset += piece.byteLength;
  }
  return whole;
};

/** How the two sides name a model, so a host knows when to load another. */
export const modelKey = (model: DetectionModel): string =>
  JSON.stringify(model);

/** A failed scan's cause as one of a fixed set of words, safe to report. */
const failureReason = (error: unknown): string => {
  if (isRemoteScanError(error)) {
    return error.code;
  }
  const kind: unknown =
    error instanceof Error ? Reflect.get(error, "kind") : undefined;
  return isString(kind) && ACTION_ERROR_KINDS.includes(kind) ? kind : "unknown";
};

/**
 * The phone's side of a pairing: finds the host, tells it which model to load,
 * and sends frames once the host says that model is ready.
 */
export const createRemoteClient = ({
  pairing,
  model,
}: {
  pairing: RemotePairing;
  model: DetectionModel;
}): RemoteClient => {
  const wanted = modelKey(model);
  // Once per page load each: whether a paired phone ever scanned remotely, and
  // whether it ever had a frame fall back, without an event per frame.
  let reportedScan = false;
  let reportedFallback = false;
  let lastFrame: RemoteLinkDetails["lastFrame"];
  let lastScan: RemoteLinkDetails["lastScan"];
  /** The camera's stream and whether video mode is asked for; both outlive a room. */
  let stream: MediaStream | undefined;
  let videoMode = false;
  /**
   * Whether the host is answering from the stream. False until its first
   * result, and again from a scan it failed to answer until its next one.
   */
  let videoHealthy = false;
  const inbox = createResultInbox<{ result: RemoteVideoResult; at: number }>({
    maxAgeMs: VIDEO_RESULT_MAX_AGE_MS,
    timeoutMs: REMOTE_SCAN_TIMEOUT_MS,
  });
  /** The squares scans have asked for lately, and when each was last asked for. */
  const watched = new Map<string, { center: FramePoint; at: number }>();
  let watchedThreshold: number | undefined;
  /** The joined room, and which peer in it last reported ready. */
  let session:
    | {
        host: string | undefined;
        /** Peers in the room, whether or not one is a ready host. */
        peers: Set<string>;
        /** The error a host reported for its model, if it reported one. */
        hostError: string | undefined;
        hostState: "loading" | "error" | undefined;
        /** Whether a host last said it is saving the video it is sent. */
        hostRecording: boolean;
        /** The last thing the room reported going wrong. */
        roomError: string | undefined;
        roomErrorCode: string | undefined;
        failedScans: number;
        greet: (peerId: string) => void;
        /** The stream the host is being sent, and the host it was added for. */
        sent: { stream: MediaStream; host: string } | undefined;
        addStream: (sending: MediaStream, host: string) => Promise<void>;
        removeStream: (sending: MediaStream) => void;
        watch: (host: string, watch: RemoteWatch) => void;
        request: (
          frame: Uint8Array,
          options: {
            target: string;
            metadata: RemoteScanMeta;
            timeoutMs: number;
          },
        ) => Promise<unknown>;
      }
    | undefined;

  /**
   * Make the stream the host is sent match what is wanted: the camera's, while
   * video mode is on and a host is ready, and none otherwise. Run on every
   * change to any of those three.
   */
  const syncStream = (): void => {
    const joined = session;
    if (!joined) {
      return;
    }
    // The host, or the peer already being sent to while it is still here: a
    // host dropped for one failed frame comes back within moments, and taking
    // the stream away and adding it again makes the two sides renegotiate.
    const host =
      joined.host ??
      (joined.sent && joined.peers.has(joined.sent.host)
        ? joined.sent.host
        : undefined);
    const wanted =
      videoMode && stream && host !== undefined ? { stream, host } : undefined;
    const { sent } = joined;
    if (sent?.stream === wanted?.stream && sent?.host === wanted?.host) {
      return;
    }
    if (sent) {
      joined.removeStream(sent.stream);
      inbox.clear();
      watched.clear();
    }
    joined.sent = wanted;
    // Not until the host's first result. Until then full-view scans run on
    // this device, each one telling the host which square to start on.
    videoHealthy = false;
    if (!wanted) {
      return;
    }
    const [track] = wanted.stream.getVideoTracks();
    const configure = () => {
      // Only while this is still the stream being sent.
      if (session === joined && joined.sent === wanted && track) {
        configureVideoSender(track);
      }
    };
    void joined.addStream(wanted.stream, wanted.host).then(configure, () => {
      if (joined.sent === wanted) {
        joined.sent = undefined;
      }
    });
    // Again a moment later: the sender only takes settings once the two sides
    // have agreed on the new track.
    window.setTimeout(configure, SENDER_RETRY_MS);
  };

  const sendWatch = (): void => {
    const sent = session?.sent;
    if (!session || !sent || watchedThreshold === undefined) {
      return;
    }
    session.watch(sent.host, {
      centers: [...watched.values()].map(({ center }) => center),
      confidenceThreshold: watchedThreshold,
    });
  };

  /**
   * Put a square on the list the host scans, or keep it there, and tell the
   * host when the list changed. Returns the square's key.
   */
  const noteWatch = (
    center: FramePoint | undefined,
    confidenceThreshold: number,
  ): string => {
    const key = viewKey(center);
    const now = performance.now();
    let changed = !watched.has(key) || watchedThreshold !== confidenceThreshold;
    watched.set(key, {
      center: center ?? { x: FRAME_MIDDLE, y: FRAME_MIDDLE },
      at: now,
    });
    watchedThreshold = confidenceThreshold;
    for (const [other, { at }] of watched) {
      if (now - at > WATCH_KEEP_MS) {
        watched.delete(other);
        changed = true;
      }
    }
    if (changed) {
      sendWatch();
    }
    return key;
  };

  return {
    ready: () => session?.host !== undefined,
    setStream: (next) => {
      stream = next;
      syncStream();
    },
    setVideoMode: (on) => {
      videoMode = on;
      syncStream();
    },
    videoMode: () => videoMode,
    streaming: () => session?.sent !== undefined && videoHealthy,
    watch: (center, confidenceThreshold) => {
      if (session?.sent) {
        noteWatch(center, confidenceThreshold);
      }
    },
    latest: async (center, confidenceThreshold) => {
      const joined = session;
      if (!joined?.sent) {
        throw new RemoteScanError("NO_VIDEO");
      }
      const key = noteWatch(center, confidenceThreshold);
      try {
        const { result, at } = await inbox.take(key);
        if (!reportedScan) {
          reportedScan = true;
          track("remote_scan", { role: "phone" });
        }
        return { ...result, heldMs: performance.now() - at };
      } catch (error) {
        // The stream stopped answering. Scans run on this device until it
        // speaks again, and the watch is repeated in case the host never heard.
        joined.failedScans += 1;
        videoHealthy = false;
        sendWatch();
        throw error;
      }
    },
    video: () =>
      session?.sent
        ? readVideoStats("outbound-rtp")
        : Promise.resolve(undefined),
    status: () =>
      remoteLinkStatus({
        joined: session !== undefined,
        hostReady: session?.host !== undefined,
        hostState: session?.hostState,
        peers: session?.peers.size ?? 0,
        roomError: session?.roomErrorCode,
        iceState: currentIceState(),
      }),
    details: () => ({
      roomError: session?.roomError,
      hostError: session?.hostError,
      hostRecording: session?.hostRecording ?? false,
      ice: iceDetails(),
      failedScans: session?.failedScans ?? 0,
      lastFrame,
      lastScan,
    }),
    path: readConnectionPath,
    report: (stages) => {
      lastScan = stages;
    },
    scan: async (jpeg, meta, encodeMs) => {
      lastFrame = { type: jpeg.type, bytes: jpeg.size, encodeMs };
      // One read: the await below must be judged against the session and host
      // the frame was sent to, not whatever replaced them meanwhile.
      const sentIn = session;
      const host = sentIn?.host;
      if (!sentIn || host === undefined) {
        throw new RemoteScanError("NO_HOST");
      }
      try {
        // As bytes, which Trystero frames without the wait a Blob costs it, so
        // a frame's pieces leave in the order they are handed over.
        const frame = new Uint8Array(await jpeg.arrayBuffer());
        const reply = await sentIn.request(frame, {
          target: host,
          metadata: meta,
          timeoutMs: REMOTE_SCAN_TIMEOUT_MS,
        });
        if (!isRemoteScanReply(reply)) {
          throw new RemoteScanError("BAD_REPLY");
        }
        if (!reportedScan) {
          reportedScan = true;
          track("remote_scan", { role: "phone" });
        }
        return reply;
      } catch (error) {
        // A host that failed one frame is not sent the next. Asking again is
        // what brings it back: it answers every hello with where it stands.
        sentIn.failedScans += 1;
        if (!reportedFallback) {
          reportedFallback = true;
          track("remote_fallback", { reason: failureReason(error) });
        }
        if (session === sentIn && sentIn.host === host) {
          sentIn.host = undefined;
          sentIn.greet(host);
          syncStream();
        }
        throw error;
      }
    },
    connect: () => {
      const room = joinPairedRoom(pairing);
      const hello = room.makeAction<RemoteHello>(HELLO_ACTION);
      const status = room.makeAction(STATUS_ACTION);
      const scan = room.makeAction(SCAN_ACTION, { kind: "request" });
      const piece = room.makeAction(PIECE_ACTION);
      const watch = room.makeAction<RemoteWatch>(WATCH_ACTION);
      const result = room.makeAction(RESULT_ACTION);
      let frameId = 0;
      const joined: NonNullable<typeof session> = {
        host: undefined,
        peers: new Set(),
        hostError: undefined,
        hostState: undefined,
        hostRecording: false,
        roomError: undefined,
        roomErrorCode: undefined,
        failedScans: 0,
        sent: undefined,
        addStream: (sending, host) => room.addStream(sending, { target: host }),
        removeStream: (sending) => {
          room.removeStream(sending);
        },
        watch: (host, wanted) => {
          watch.send(wanted, { target: host }).catch(() => undefined);
        },
        greet: (peerId) => {
          // A hello that cannot be delivered needs no handling: the peer left,
          // and its replacement is greeted when it joins.
          hello.send({ model }, { target: peerId }).catch(() => undefined);
        },
        request: (frame, { target, metadata, timeoutMs }) => {
          const pieces = splitFrame(frame, FRAME_PIECE_BYTES);
          frameId += 1;
          const id = frameId;
          pieces.slice(0, -1).forEach((bytes, index) => {
            const pieceMeta: RemotePieceMeta = { id, index };
            // A piece that cannot be sent leaves the host short of one, which
            // fails the request below and sends the frame to the local worker.
            piece
              .send(bytes, { target, metadata: pieceMeta })
              .catch(() => undefined);
          });
          return scan.request(pieces[pieces.length - 1], {
            target,
            metadata: JSON.parse(
              JSON.stringify({
                ...metadata,
                pieces:
                  pieces.length > 1 ? { id, count: pieces.length } : undefined,
              }),
            ),
            timeoutMs,
          });
        },
      };
      session = joined;
      result.onMessage((data, { peerId }) => {
        if (peerId !== joined.sent?.host || !isRemoteVideoResult(data)) {
          return;
        }
        videoHealthy = true;
        inbox.offer(data.key, { result: data, at: performance.now() });
      });
      room.onPeerJoin(({ peerId }) => {
        joined.peers.add(peerId);
        joined.greet(peerId);
      });
      room.onError((error) => {
        joined.roomErrorCode = error.code;
        joined.roomError =
          error.code === "peer-connect-failed" && !error.turnConfigured
            ? "peer-connect-failed (no relay)"
            : error.code;
      });
      room.onPeerLeave(({ peerId }) => {
        joined.peers.delete(peerId);
        if (joined.host === peerId) {
          joined.host = undefined;
        }
        if (joined.peers.size === 0) {
          joined.hostError = undefined;
          joined.hostState = undefined;
          joined.hostRecording = false;
        }
        syncStream();
      });
      status.onMessage((data, { peerId }) => {
        if (!isRemoteHostStatus(data)) {
          return;
        }
        joined.hostRecording = data.recording === true;
        if (data.ready && data.model === wanted) {
          joined.host = peerId;
          joined.hostError = undefined;
          joined.hostState = undefined;
          joined.roomError = undefined;
          joined.roomErrorCode = undefined;
          syncStream();
          return;
        }
        if (joined.host === peerId) {
          joined.host = undefined;
        }
        joined.hostState = data.error ? "error" : "loading";
        joined.hostError = data.error;
        syncStream();
      });
      syncStream();
      return () => {
        if (session === joined) {
          session = undefined;
        }
        inbox.clear();
        watched.clear();
        void room.leave();
      };
    },
  };
};
