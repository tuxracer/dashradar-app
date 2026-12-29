import { track } from "@vercel/analytics";
import { joinRoom } from "trystero";
import type { Room } from "trystero";
import { isNumber, isPlainObject, isString } from "remeda";
import type { DetectionModel } from "@/lib/detectionModels";
import type { RemotePairing } from "@/lib/remotePairing";
import {
  ACTION_ERROR_KINDS,
  FRAME_PIECE_BYTES,
  HELLO_ACTION,
  ICE_ATTEMPTS_KEPT,
  LOCAL_NETWORK_PERMISSIONS,
  LOCAL_NETWORK_PROBE_ADDRESS,
  MS_PER_SECOND,
  PIECE_ACTION,
  PRIVATE_IPV4,
  REMOTE_APP_ID,
  REMOTE_SCAN_TIMEOUT_MS,
  SCAN_ACTION,
  STATUS_ACTION,
} from "./consts";
import type {
  ConnectionPath,
  IceDetails,
  RemoteClient,
  RemoteHello,
  RemoteLinkDetails,
  RemoteLinkFacts,
  RemoteLinkStatus,
  RemotePieceMeta,
  RemoteScanMeta,
} from "./types";
import {
  isRemoteHostStatus,
  isRemoteScanError,
  isRemoteScanReply,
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
  /** The joined room, and which peer in it last reported ready. */
  let session:
    | {
        host: string | undefined;
        /** Peers in the room, whether or not one is a ready host. */
        peers: Set<string>;
        /** The error a host reported for its model, if it reported one. */
        hostError: string | undefined;
        hostState: "loading" | "error" | undefined;
        /** The last thing the room reported going wrong. */
        roomError: string | undefined;
        roomErrorCode: string | undefined;
        failedScans: number;
        greet: (peerId: string) => void;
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

  return {
    ready: () => session?.host !== undefined,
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
      let frameId = 0;
      const joined: NonNullable<typeof session> = {
        host: undefined,
        peers: new Set(),
        hostError: undefined,
        hostState: undefined,
        roomError: undefined,
        roomErrorCode: undefined,
        failedScans: 0,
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
        }
      });
      status.onMessage((data, { peerId }) => {
        if (!isRemoteHostStatus(data)) {
          return;
        }
        if (data.ready && data.model === wanted) {
          joined.host = peerId;
          joined.hostError = undefined;
          joined.hostState = undefined;
          joined.roomError = undefined;
          joined.roomErrorCode = undefined;
          return;
        }
        if (joined.host === peerId) {
          joined.host = undefined;
        }
        joined.hostState = data.error ? "error" : "loading";
        joined.hostError = data.error;
      });
      return () => {
        if (session === joined) {
          session = undefined;
        }
        void room.leave();
      };
    },
  };
};
