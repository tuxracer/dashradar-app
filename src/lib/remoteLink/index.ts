import { joinRoom } from "trystero";
import type { Room } from "trystero";
import type { DetectionModel } from "@/lib/detectionModels";
import type { RemotePairing } from "@/lib/remotePairing";
import {
  HELLO_ACTION,
  REMOTE_APP_ID,
  REMOTE_SCAN_TIMEOUT_MS,
  SCAN_ACTION,
  STATUS_ACTION,
} from "./consts";
import type { RemoteClient, RemoteHello } from "./types";
import {
  isRemoteHostStatus,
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
  /** The joined room, and which peer in it last reported ready. */
  let session:
    | {
        host: string | undefined;
        greet: (peerId: string) => void;
        request: (
          jpeg: Blob,
          options: { target: string; metadata: unknown; timeoutMs: number },
        ) => Promise<unknown>;
      }
    | undefined;

  return {
    ready: () => session?.host !== undefined,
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
        return reply;
      } catch (error) {
        // A host that failed one frame is not sent the next. Asking again is
        // what brings it back: it answers every hello with where it stands.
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
        joined.greet(peerId);
      });
      room.onPeerLeave(({ peerId }) => {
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
        } else if (joined.host === peerId) {
          joined.host = undefined;
        }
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
