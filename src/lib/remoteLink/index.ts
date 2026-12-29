import { track } from "@vercel/analytics";
import { joinRoom } from "trystero";
import type { Room } from "trystero";
import { isString } from "remeda";
import type { DetectionModel } from "@/lib/detectionModels";
import type { RemotePairing } from "@/lib/remotePairing";
import {
  ACTION_ERROR_KINDS,
  HELLO_ACTION,
  REMOTE_APP_ID,
  REMOTE_SCAN_TIMEOUT_MS,
  SCAN_ACTION,
  STATUS_ACTION,
} from "./consts";
import type { RemoteClient, RemoteHello } from "./types";
import {
  isRemoteHostStatus,
  isRemoteScanError,
  isRemoteScanReply,
  RemoteScanError,
} from "./types";

export * from "./consts";
export * from "./types";

/**
 * Join the room a pairing names. The relays only introduce the two sides, and
 * the secret encrypts that introduction; frames travel peer to peer. Identities
 * are throwaway because the pairing, not a keypair, is what says who may join.
 */
export const joinPairedRoom = (pairing: RemotePairing): Room =>
  joinRoom(
    { appId: REMOTE_APP_ID, password: pairing.secret, identity: "none" },
    pairing.room,
  );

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
  /** The joined room, and which peer in it last reported ready. */
  let session:
    | {
        host: string | undefined;
        /** Peers in the room, whether or not one is a ready host. */
        peers: Set<string>;
        /** What the peer last said about its model, if it was not "ready". */
        waitingOn: string | undefined;
        /** The last thing the room reported going wrong. */
        roomError: string | undefined;
        failedScans: number;
        greet: (peerId: string) => void;
        request: (
          jpeg: Blob,
          options: { target: string; metadata: unknown; timeoutMs: number },
        ) => Promise<unknown>;
      }
    | undefined;

  return {
    ready: () => session?.host !== undefined,
    describe: () => {
      if (!session) {
        return "off";
      }
      const { host, peers, waitingOn, roomError, failedScans } = session;
      const step =
        host !== undefined
          ? "ready"
          : peers.size === 0
            ? "looking for host"
            : (waitingOn ?? "host found, no answer yet");
      return [
        step,
        roomError,
        failedScans > 0 ? `${failedScans} failed` : undefined,
      ]
        .filter((part) => part !== undefined)
        .join(" · ");
    },
    scan: async (jpeg, meta) => {
      // One read: the await below must be judged against the session and host
      // the frame was sent to, not whatever replaced them meanwhile.
      const sentIn = session;
      const host = sentIn?.host;
      if (!sentIn || host === undefined) {
        throw new RemoteScanError("NO_HOST");
      }
      try {
        const reply = await sentIn.request(jpeg, {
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
      const joined: NonNullable<typeof session> = {
        host: undefined,
        peers: new Set(),
        waitingOn: undefined,
        roomError: undefined,
        failedScans: 0,
        greet: (peerId) => {
          // A hello that cannot be delivered needs no handling: the peer left,
          // and its replacement is greeted when it joins.
          hello.send({ model }, { target: peerId }).catch(() => undefined);
        },
        request: (jpeg, { target, metadata, timeoutMs }) =>
          scan.request(jpeg, {
            target,
            metadata: JSON.parse(JSON.stringify(metadata)),
            timeoutMs,
          }),
      };
      session = joined;
      room.onPeerJoin(({ peerId }) => {
        joined.peers.add(peerId);
        joined.greet(peerId);
      });
      room.onError((error) => {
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
      });
      status.onMessage((data, { peerId }) => {
        if (!isRemoteHostStatus(data)) {
          return;
        }
        if (data.ready && data.model === wanted) {
          joined.host = peerId;
          joined.waitingOn = undefined;
          joined.roomError = undefined;
          return;
        }
        if (joined.host === peerId) {
          joined.host = undefined;
        }
        joined.waitingOn = data.error
          ? `host error ${data.error}`
          : "host loading model";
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
