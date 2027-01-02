import type { DetectionWorkerLike } from "@/lib/detectionEngine";
import type { DetectRequest, FrameCodec } from "@/lib/remoteFrameCodec";
import type {
  RemoteClient,
  RemoteScanReply,
  RemoteScanStages,
} from "@/lib/remoteLink";
import { compareScenes } from "@/lib/sceneChange";
import type { SceneSignature } from "@/lib/sceneChange";
import { BUILD_LABEL_LENGTH } from "@/lib/remoteLink";
import { SCENE_BASELINES_MAX } from "@/workers/detection/consts";
import { topDetectionIndex } from "@/workers/detection/inference";
import type { DetectionCrop, WorkerResponse } from "@/workers/detection/types";

/**
 * A detection worker that hands each frame to a paired computer while one is
 * reachable and to the real worker on this device otherwise. The local worker
 * still loads the model, so it can take any frame the instant the link drops:
 * a frame the host fails to answer is scanned here, never dropped, and the
 * detector is never left waiting on a network.
 *
 * To the engine this is one worker answering one frame at a time. Replies from
 * the host carry `remote`, which is all the engine learns about where a scan ran.
 */
export const createRemoteWorker = ({
  local,
  client,
  codec,
}: {
  /** The real worker; owned by this one and terminated with it. */
  local: DetectionWorkerLike;
  client: RemoteClient;
  codec: FrameCodec;
}): DetectionWorkerLike => {
  let terminated = false;
  /**
   * The scene gate's baselines for frames sent to the host, as the worker keeps
   * its own: the last frame scanned per view, not the last one seen.
   */
  const baselines = new Map<string, SceneSignature>();
  /** The last answered frame's timings, sent to the host with the next frame. */
  let lastStages: RemoteScanStages | undefined;

  const worker: DetectionWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: (message, transfer) => {
      if (message.type === "detect" && client.ready()) {
        void scanRemotely(message);
        return;
      }
      local.postMessage(message, transfer);
    },
    terminate: () => {
      terminated = true;
      local.terminate();
    },
  };
  // Looked up per event: the engine swaps its handlers during teardown.
  local.onmessage = (event) => worker.onmessage?.(event);
  local.onerror = (event) => worker.onerror?.(event);

  const emit = (message: WorkerResponse): void => {
    worker.onmessage?.(new MessageEvent("message", { data: message }));
  };

  const rememberScene = (view: string, signature: SceneSignature): void => {
    baselines.delete(view);
    baselines.set(view, signature);
    if (baselines.size > SCENE_BASELINES_MAX) {
      const [stalest] = baselines.keys();
      baselines.delete(stalest);
    }
  };

  const scanRemotely = async (request: DetectRequest): Promise<void> => {
    const { frame, center, side, source } = request;
    const view = `${center?.x ?? ""}:${center?.y ?? ""}:${side ?? ""}`;
    let reply: RemoteScanReply | undefined;
    let sceneDelta: number | undefined;
    let sent: Omit<RemoteScanStages, "host" | "model" | "finishMs"> | undefined;
    // Video mode never sends a full-height square as a picture. Until the
    // stream is answering, the scan runs here, and asks the host to start.
    if (side === undefined && client.videoMode() && !client.streaming()) {
      client.watch(center, request.confidenceThreshold);
      local.postMessage(request, [frame]);
      return;
    }
    try {
      if (side === undefined && client.streaming()) {
        // A full-height square in video mode: the host is already scanning the
        // stream, so nothing is read, encoded or sent for this frame. The scan
        // takes the host's next result for the square.
        const waitStart = performance.now();
        const result = await client.latest(center, request.confidenceThreshold);
        reply = result;
        sent = {
          build: __COMMIT_SHA__.slice(0, BUILD_LABEL_LENGTH),
          bytes: 0,
          readMs: 0,
          encodeMs: 0,
          requestMs: performance.now() - waitStart,
          video: result.video,
          heldMs: result.heldMs,
        };
      } else {
        const gateStart = performance.now();
        const input = await codec.readInput(request);
        if (terminated) {
          frame.close();
          return;
        }
        const baseline = baselines.get(view);
        const scene = baseline
          ? compareScenes(baseline, input.signature)
          : undefined;
        if (!request.forceScan && scene && !scene.changed) {
          frame.close();
          emit({
            type: "scan-skipped",
            gateMs: performance.now() - gateStart,
            delta: scene.delta,
            remote: true,
          });
          return;
        }
        sceneDelta = scene?.delta;
        const encodeStart = performance.now();
        const encoded = await input.encode();
        if (terminated) {
          frame.close();
          return;
        }
        const requestStart = performance.now();
        reply = await client.scan(
          encoded,
          {
            center,
            side,
            source: source ?? { width: frame.width, height: frame.height },
            confidenceThreshold: request.confidenceThreshold,
            last: lastStages,
          },
          requestStart - encodeStart,
        );
        sent = {
          readFrom: input.readFrom,
          copyMs: input.copyMs,
          convertMs: input.convertMs,
          build: __COMMIT_SHA__.slice(0, BUILD_LABEL_LENGTH),
          bytes: encoded.size,
          readMs: encodeStart - gateStart,
          encodeMs: requestStart - encodeStart,
          requestMs: performance.now() - requestStart,
        };
        rememberScene(view, input.signature);
      }
    } catch {
      // Nothing to report from here: the failure shows as this frame's reply
      // arriving without `remote`, and the client stops offering the host.
      reply = undefined;
    }
    if (terminated) {
      frame.close();
      return;
    }
    if (!reply || !sent) {
      // The same frame, so no scan is lost. Forced, because the local worker's
      // gate would compare it against whatever it last scanned, however old.
      local.postMessage({ ...request, forceScan: true }, [frame]);
      return;
    }

    // Both need the whole frame, as in the worker: boxes are normalized to it,
    // so a cutout from the model's square would land somewhere else.
    const { detections, timing } = reply;
    const finishStart = performance.now();
    const topIndex = topDetectionIndex(detections);
    let crop: DetectionCrop | undefined;
    if (request.includeCrop !== false && !source && topIndex !== undefined) {
      const image = await codec.cutCrop(frame, detections[topIndex].box);
      crop = image && { image, detectionIndex: topIndex };
    }
    const saved =
      request.includeFrame &&
      !source &&
      (detections.length > 0 || request.includeEmptyFrame)
        ? await codec.encodeFrame(frame)
        : undefined;
    frame.close();
    // Terminated while the cutout was being made: nobody is left to own it.
    if (terminated) {
      crop?.image.close();
      return;
    }
    lastStages = {
      ...sent,
      host: reply.host,
      model: timing,
      finishMs: performance.now() - finishStart,
    };
    client.report(lastStages);
    emit({
      type: "detections",
      detections,
      timing,
      crop,
      frame: saved,
      sceneDelta,
      remote: true,
    });
  };

  return worker;
};
