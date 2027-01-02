import { track } from "@vercel/analytics";
import { BehaviorSubject, distinctUntilChanged, skip } from "rxjs";
import { SW_CONTROL_TIMEOUT_MS } from "@/lib/detectionEngine";
import type { DetectionWorkerLike } from "@/lib/detectionEngine";
import { reportableModelName } from "@/lib/detectionModels";
import type { DetectionModel } from "@/lib/detectionModels";
import {
  BUILD_LABEL_LENGTH,
  HELLO_ACTION,
  MS_PER_SECOND,
  isRemoteHello,
  isRemotePieceMeta,
  isRemoteScanMeta,
  isRemoteWatch,
  joinFrame,
  joinPairedRoom,
  modelKey,
  PIECE_ACTION,
  PIECE_WAIT_MS,
  preferFreshVideo,
  readConnectionPath,
  readVideoStats,
  RESULT_ACTION,
  SCAN_ACTION,
  STATUS_ACTION,
  frameAgeFrom,
  viewKey,
  WATCH_ACTION,
} from "@/lib/remoteLink";
import type {
  RemoteHostStatus,
  RemoteScanMeta,
  RemoteVideoResult,
  RemoteWatch,
  RemoteScanReply,
  RemoteScanStages,
} from "@/lib/remoteLink";
import type { RemotePairing } from "@/lib/remotePairing";
import { waitForServiceWorkerControl } from "@/lib/serviceWorker";
import { INPUT_SIZE } from "@/workers/detection/consts";
import { DetectionError, isWorkerResponse } from "@/workers/detection/types";
import type { WorkerRequest } from "@/workers/detection/types";
import {
  HOST_STATS_INTERVAL_MS,
  INITIAL_HOST_SNAPSHOT,
  NETWORK_WINDOW,
  VIDEO_FRAME_POLL_MS,
  VIDEO_IDLE_MS,
} from "./consts";
import type { RemoteHost, RemoteHostSnapshot } from "./types";

export * from "./consts";
export type * from "./types";

/** The bytes of a received frame or piece, copied out of whatever the link delivers. */
const frameBytes = (data: unknown): Uint8Array<ArrayBuffer> | undefined => {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data.slice(0));
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(
      data.buffer,
      data.byteOffset,
      data.byteLength,
    ).slice();
  }
  return undefined;
};

type DetectRequest = Extract<WorkerRequest, { type: "detect" }>;

const rest = (ms: number) =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });

/**
 * Wait for the video to show a frame it was not showing at `shownAt`. The
 * browser's own callback says so at once; the timer covers a browser that
 * does not call back for a video it is not painting, and cannot say when the
 * frame was captured. Resolves with `fresh` false when none came.
 */
const newVideoFrame = (video: HTMLVideoElement, shownAt: number) =>
  new Promise<{ fresh: boolean; frame?: VideoFrameCallbackMetadata }>(
    (resolve) => {
      const timer = window.setTimeout(() => {
        resolve({ fresh: video.currentTime !== shownAt });
      }, VIDEO_FRAME_POLL_MS);
      video.requestVideoFrameCallback((_now, frame) => {
        window.clearTimeout(timer);
        resolve({ fresh: true, frame });
      });
    },
  );

/**
 * The computer's side of a pairing: loads whichever model the phone asks for
 * into the ordinary detection worker and answers each frame the phone sends
 * with that worker's detections. It holds no camera and no pump; the phone
 * decides what is scanned and when.
 */
export const createRemoteHost = ({
  pairing,
  createWorker,
}: {
  pairing: RemotePairing;
  createWorker: () => DetectionWorkerLike;
}): RemoteHost => {
  const snapshot$ = new BehaviorSubject<RemoteHostSnapshot>(
    INITIAL_HOST_SNAPSHOT,
  );
  const publish = (patch: Partial<RemoteHostSnapshot>) => {
    snapshot$.next({ ...snapshot$.value, ...patch });
  };

  const recording$ = new BehaviorSubject(false);

  const start = () => {
    let stopped = false;
    track("remote_host_open");
    const room = joinPairedRoom(pairing);
    const hello = room.makeAction(HELLO_ACTION);
    const status = room.makeAction<RemoteHostStatus>(STATUS_ACTION);
    const scan = room.makeAction(SCAN_ACTION, { kind: "request" });
    const piece = room.makeAction(PIECE_ACTION);

    /** The earlier pieces of the one frame each phone is part-way through sending. */
    const gathering = new Map<
      string,
      { id: number; parts: Map<number, Uint8Array> }
    >();
    const watch = room.makeAction(WATCH_ACTION);
    const result = room.makeAction<RemoteVideoResult>(RESULT_ACTION);
    /** The squares each phone in video mode wants scanned. */
    const watching = new Map<string, RemoteWatch>();
    /** The element playing each phone's stream; replacing one ends its loop. */
    const playing = new Map<string, HTMLVideoElement>();
    let videoScans = 0;
    let videoScansAtLastSample = 0;
    watch.onMessage((data, { peerId }) => {
      if (isRemoteWatch(data)) {
        watching.set(peerId, data);
      }
    });

    /**
     * Scan one phone's video stream for as long as it plays: the newest frame
     * each time, the watched squares in turn, one frame in the worker at once.
     * Each result is sent as soon as it is ready, with nobody having asked.
     */
    const scanVideo = async (peerId: string, video: HTMLVideoElement) => {
      let turn = 0;
      let shownAt = -1;
      while (!stopped && playing.get(peerId) === video) {
        const serving = session;
        const wanted = watching.get(peerId);
        const size = { width: video.videoWidth, height: video.videoHeight };
        if (
          !serving?.ready ||
          !wanted ||
          wanted.centers.length === 0 ||
          // Never enlarged: a stream smaller than the input is not scanned,
          // and the phone goes back to sending pictures.
          Math.min(size.width, size.height) < INPUT_SIZE
        ) {
          await rest(VIDEO_IDLE_MS);
          continue;
        }
        const shown = await newVideoFrame(video, shownAt);
        if (!shown.fresh) {
          continue;
        }
        shownAt = video.currentTime;
        const started = performance.now();
        let frame: ImageBitmap;
        try {
          frame = await createImageBitmap(video);
        } catch {
          await rest(VIDEO_IDLE_MS);
          continue;
        }
        // The model or the stream may have changed while the frame was read.
        if (session !== serving || playing.get(peerId) !== video) {
          frame.close();
          continue;
        }
        const decodeMs = performance.now() - started;
        const center = wanted.centers[turn % wanted.centers.length];
        turn += 1;
        const reply = scanInTurn(serving, {
          type: "detect",
          frame,
          includeCrop: false,
          includeFrame: false,
          center,
          confidenceThreshold: wanted.confidenceThreshold,
          // No scene gate here: the phone's engine keeps its own.
          forceScan: true,
        });
        try {
          const answered = await reply;
          videoScans += 1;
          result
            .send(
              JSON.parse(
                JSON.stringify({
                  ...answered,
                  key: viewKey(center),
                  video: size,
                  host: {
                    decodeMs,
                    totalMs: performance.now() - started,
                    build: __COMMIT_SHA__.slice(0, BUILD_LABEL_LENGTH),
                    ...frameAgeFrom(shown.frame, performance.now()),
                  },
                }),
              ),
              { target: peerId },
            )
            .catch(() => undefined);
        } catch {
          // The session ended under the frame; the loop meets its replacement.
          await rest(VIDEO_IDLE_MS);
        }
      }
    };

    const stopVideo = (peerId: string) => {
      const video = playing.get(peerId);
      playing.delete(peerId);
      watching.delete(peerId);
      if (video) {
        video.srcObject = null;
      }
      if (snapshot$.value.videoElement === video) {
        publish({
          videoElement: undefined,
          videoStream: undefined,
          video: undefined,
        });
      }
    };

    room.onPeerStream((stream, { peerId }) => {
      // Announced again for a stream already playing: leave it running.
      if (playing.get(peerId)?.srcObject === stream) {
        return;
      }
      stopVideo(peerId);
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      playing.set(peerId, video);
      preferFreshVideo();
      // A stream the phone takes away ends its tracks, which ends the loop.
      stream.getVideoTracks().forEach((track) => {
        track.addEventListener("ended", () => {
          if (playing.get(peerId) === video) {
            stopVideo(peerId);
          }
        });
      });
      // Taking the track off the connection does not end it, only removes it.
      stream.addEventListener("removetrack", () => {
        if (playing.get(peerId) === video) {
          stopVideo(peerId);
        }
      });
      video.play().catch(() => undefined);
      publish({ videoElement: video, videoStream: stream });
      void scanVideo(peerId, video);
    });

    let pieceArrived: (() => void) | undefined;
    piece.onMessage((data, { peerId, metadata }) => {
      const bytes = frameBytes(data);
      if (!bytes || !isRemotePieceMeta(metadata)) {
        return;
      }
      let frame = gathering.get(peerId);
      // A new frame's piece drops whatever was left of the one before it.
      if (frame?.id !== metadata.id) {
        frame = { id: metadata.id, parts: new Map() };
        gathering.set(peerId, frame);
      }
      frame.parts.set(metadata.index, bytes);
      pieceArrived?.();
    });

    /**
     * A frame whole again: its earlier pieces followed by the one its request
     * carried. Undefined when a piece never came.
     */
    const wholeFrame = async (
      peerId: string,
      last: Uint8Array<ArrayBuffer>,
      pieces: RemoteScanMeta["pieces"],
    ): Promise<Uint8Array<ArrayBuffer> | undefined> => {
      if (!pieces) {
        return last;
      }
      const deadline = performance.now() + PIECE_WAIT_MS;
      for (;;) {
        const frame = gathering.get(peerId);
        if (frame?.id === pieces.id && frame.parts.size === pieces.count - 1) {
          gathering.delete(peerId);
          const earlier = Array.from({ length: pieces.count - 1 }, (_, index) =>
            frame.parts.get(index),
          );
          return earlier.every((part) => part !== undefined)
            ? joinFrame([...earlier, last])
            : undefined;
        }
        const left = deadline - performance.now();
        if (left <= 0 || stopped) {
          return undefined;
        }
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, left);
          pieceArrived = () => {
            window.clearTimeout(timer);
            resolve();
          };
        });
        pieceArrived = undefined;
      }
    };

    /** One loaded (or loading) model and the frames waiting on its worker. */
    type Session = {
      key: string;
      worker: DetectionWorkerLike;
      ready: boolean;
      /** Oldest first: the worker answers frames in the order it was sent them. */
      waiting: {
        resolve: (reply: RemoteScanReply) => void;
        reject: (error: Error) => void;
      }[];
      /** Settles when the last frame handed to the worker has been answered. */
      turn: Promise<unknown>;
    };
    let session: Session | undefined;

    /**
     * Hand the worker one frame and wait for its answer, after every frame
     * asked for before it. One at a time because the worker's scan shares a
     * canvas and a model session, so two started together corrupt each other,
     * and its answers carry no name to tell them apart by. A video stream and
     * a picture sent for a closer look can both want a scan at once.
     */
    const scanInTurn = (
      serving: Session,
      message: DetectRequest,
    ): Promise<RemoteScanReply> => {
      const answer = serving.turn.then(() => {
        if (session !== serving) {
          message.frame.close();
          throw new DetectionError("INFERENCE_FAILED");
        }
        return new Promise<RemoteScanReply>((resolve, reject) => {
          serving.waiting.push({ resolve, reject });
          serving.worker.postMessage(message, [message.frame]);
        });
      });
      serving.turn = answer.catch(() => undefined);
      return answer;
    };
    let scans = 0;
    let inferenceMs = 0;
    let stages: RemoteScanStages | undefined;
    /** The network's share of each recent frame, oldest first. */
    const networkMs: number[] = [];
    const networkSummary = (): RemoteHostSnapshot["network"] => {
      if (networkMs.length === 0) {
        return undefined;
      }
      const sorted = networkMs.toSorted((a, b) => a - b);
      return {
        median: sorted[Math.floor(sorted.length / 2)],
        least: sorted[0],
        most: sorted[sorted.length - 1],
        frames: sorted.length,
      };
    };

    const currentStatus = (): RemoteHostStatus => ({
      ready: session?.ready ?? false,
      model: session?.key,
      error: snapshot$.value.error,
      recording: recording$.value,
    });
    /** Tell one peer, or the whole room, where the model stands. */
    const announce = (peerId?: string) => {
      // Undeliverable means the peer left, and a new one is told when it asks.
      status
        .send(currentStatus(), peerId ? { target: peerId } : undefined)
        .catch(() => undefined);
    };

    const recordingChanges = recording$
      .pipe(distinctUntilChanged(), skip(1))
      .subscribe(() => {
        announce();
      });

    const endSession = (reason: DetectionError) => {
      const ending = session;
      session = undefined;
      if (!ending) {
        return;
      }
      ending.worker.terminate();
      ending.waiting.splice(0).forEach(({ reject }) => {
        reject(reason);
      });
    };

    const loadModel = (model: DetectionModel) => {
      endSession(new DetectionError("WORKER_CRASHED"));
      const worker = createWorker();
      const loading: Session = {
        key: modelKey(model),
        worker,
        ready: false,
        waiting: [],
        turn: Promise.resolve(),
      };
      session = loading;
      publish({
        model: "loading",
        modelName: reportableModelName(model),
        progress: undefined,
        error: undefined,
      });
      const fail = (code: DetectionError["code"]) => {
        if (session !== loading) {
          return;
        }
        publish({ model: "error", error: code });
        endSession(new DetectionError(code));
        announce();
      };
      worker.onerror = () => {
        fail("WORKER_CRASHED");
      };
      worker.onmessage = (event: MessageEvent) => {
        const message: unknown = event.data;
        if (session !== loading || !isWorkerResponse(message)) {
          return;
        }
        switch (message.type) {
          case "model-progress": {
            const { loaded, total } = message.progress;
            publish({ progress: total > 0 ? loaded / total : undefined });
            break;
          }
          case "ready": {
            loading.ready = true;
            publish({ model: "ready", progress: undefined });
            announce();
            break;
          }
          case "detections": {
            // The first frame served this page load: the host was really used.
            if (scans === 0) {
              track("remote_scan", { role: "host" });
            }
            scans += 1;
            inferenceMs = message.timing.inferenceMs;
            loading.waiting.shift()?.resolve({
              detections: message.detections,
              timing: message.timing,
            });
            break;
          }
          case "worker-error": {
            fail(message.code);
            break;
          }
          default:
            break;
        }
      };
      worker.postMessage({ type: "probe" });
      // In production a first visit's download is only cached once a service
      // worker controls the page, as in the engine.
      void (
        import.meta.env.PROD
          ? waitForServiceWorkerControl(SW_CONTROL_TIMEOUT_MS)
          : Promise.resolve()
      ).then(() => {
        if (session === loading) {
          worker.postMessage({ type: "load", model });
        }
      });
    };

    const countPeers = () => {
      publish({ peers: Object.keys(room.getPeers()).length });
    };
    room.onPeerJoin(() => {
      countPeers();
      publish({ linkError: undefined });
    });
    room.onError((error) => {
      publish({
        linkError:
          error.code === "peer-connect-failed" && !error.turnConfigured
            ? "peer-connect-failed (no relay)"
            : error.code,
      });
    });
    room.onPeerLeave(({ peerId }) => {
      gathering.delete(peerId);
      stopVideo(peerId);
      countPeers();
    });

    hello.onMessage((data, { peerId }) => {
      if (!isRemoteHello(data)) {
        return;
      }
      if (session?.key !== modelKey(data.model)) {
        loadModel(data.model);
      }
      announce(peerId);
    });

    scan.onRequest(async (data, { peerId, metadata }) => {
      const serving = session;
      const last = frameBytes(data);
      if (!serving?.ready || !last || !isRemoteScanMeta(metadata)) {
        // The phone scans a refused frame itself.
        throw new DetectionError("INFERENCE_FAILED");
      }
      if (metadata.last) {
        stages = metadata.last;
        if (stages.host) {
          networkMs.push(stages.requestMs - stages.host.totalMs);
          if (networkMs.length > NETWORK_WINDOW) {
            networkMs.shift();
          }
        }
      }
      const received = performance.now();
      const bytes = await wholeFrame(peerId, last, metadata.pieces);
      if (!bytes || session !== serving) {
        throw new DetectionError("INFERENCE_FAILED");
      }
      const frame = await createImageBitmap(new Blob([bytes]));
      const decodeMs = performance.now() - received;
      // The model may have been swapped or the host stopped while it decoded.
      if (session !== serving) {
        frame.close();
        throw new DetectionError("INFERENCE_FAILED");
      }
      const answered = await scanInTurn(serving, {
        type: "detect",
        frame,
        includeCrop: false,
        includeFrame: false,
        center: metadata.center,
        side: metadata.side,
        source: metadata.source,
        confidenceThreshold: metadata.confidenceThreshold,
        // The phone already ran the scene gate before spending the upload.
        forceScan: true,
      });
      return JSON.parse(
        JSON.stringify({
          ...answered,
          host: {
            decodeMs,
            totalMs: performance.now() - received,
            build: __COMMIT_SHA__.slice(0, BUILD_LABEL_LENGTH),
          },
        }),
      );
    });

    const stats = window.setInterval(() => {
      if (scans !== snapshot$.value.scans) {
        publish({ scans, inferenceMs, stages, network: networkSummary() });
      }
      const scansPerSecond =
        ((videoScans - videoScansAtLastSample) * MS_PER_SECOND) /
        HOST_STATS_INTERVAL_MS;
      videoScansAtLastSample = videoScans;
      if (snapshot$.value.videoElement) {
        void readVideoStats("inbound-rtp").then((stats) => {
          if (!stopped && snapshot$.value.videoElement) {
            publish({ video: stats && { ...stats, scansPerSecond } });
          }
        });
      }
      void readConnectionPath().then((path) => {
        // The stats answer late, and the round trip rarely moves between reads.
        if (
          !stopped &&
          JSON.stringify(path) !== JSON.stringify(snapshot$.value.path)
        ) {
          publish({ path });
        }
      });
    }, HOST_STATS_INTERVAL_MS);

    return () => {
      if (stopped) {
        return;
      }
      stopped = true;
      window.clearInterval(stats);
      recordingChanges.unsubscribe();
      [...playing.keys()].forEach(stopVideo);
      endSession(new DetectionError("WORKER_CRASHED"));
      void room.leave();
      snapshot$.next(INITIAL_HOST_SNAPSHOT);
    };
  };

  return {
    getSnapshot: () => snapshot$.value,
    subscribe: (onChange) => {
      const subscription = snapshot$.pipe(skip(1)).subscribe(onChange);
      return () => {
        subscription.unsubscribe();
      };
    },
    start,
    setRecording: (recording) => {
      recording$.next(recording);
    },
  };
};
