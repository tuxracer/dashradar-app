import { describe, expect, it, vi } from "vitest";
import type { DetectionWorkerLike } from "@/lib/detectionEngine";
import type { DetectRequest, FrameCodec } from "@/lib/remoteFrameCodec";
import type { RemoteClient, RemoteScanReply } from "@/lib/remoteLink";
import { SCENE_GRID } from "@/lib/sceneChange";
import type { WorkerResponse } from "@/workers/detection/types";
import { createRemoteWorker } from ".";

const fakeFrame = () =>
  ({ width: 1280, height: 720, close: vi.fn() }) as unknown as ImageBitmap;

/** A scene signature that is flat at `level`, or has one tile moved. */
const scene = (level: number, movedTile?: number) => {
  const signature = new Float32Array(SCENE_GRID * SCENE_GRID).fill(level);
  if (movedTile !== undefined) {
    signature[movedTile] = level + 100;
  }
  return signature;
};

const detection = {
  label: "police",
  score: 0.9,
  box: { xmin: 0.4, ymin: 0.4, xmax: 0.6, ymax: 0.6 },
};

const replyWith = (detections = [detection]): RemoteScanReply => ({
  detections,
  timing: { preprocessMs: 1, inferenceMs: 20, decodeMs: 1 },
});

/** A scan whose answer the test settles by hand. */
const deferredScan = () => {
  let resolve!: (reply: RemoteScanReply) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<RemoteScanReply>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const setup = ({ ready = true }: { ready?: boolean } = {}) => {
  const postMessage = vi.fn<DetectionWorkerLike["postMessage"]>();
  const terminate = vi.fn<DetectionWorkerLike["terminate"]>();
  const local: DetectionWorkerLike = {
    postMessage,
    terminate,
    onmessage: null,
    onerror: null,
  };
  const client = {
    ready: vi.fn(() => ready),
    scan: vi.fn<RemoteClient["scan"]>(() => Promise.resolve(replyWith())),
    connect: vi.fn(),
    details: vi.fn(),
    path: vi.fn(() => Promise.resolve(undefined)),
    report: vi.fn<RemoteClient["report"]>(),
    setStream: vi.fn(),
    setVideoMode: vi.fn(),
    videoMode: vi.fn(() => false),
    streaming: vi.fn(() => false),
    watch: vi.fn(),
    latest: vi.fn<RemoteClient["latest"]>(() =>
      Promise.resolve({
        ...replyWith(),
        key: "0.5:0.5",
        video: { width: 960, height: 540 },
      }),
    ),
    video: vi.fn(() => Promise.resolve(undefined)),
    status: vi.fn(() => ({ step: "ready" as const })),
  };
  const crop = { close: vi.fn() } as unknown as ImageBitmap;
  const codec = {
    readInput: vi.fn<FrameCodec["readInput"]>(() =>
      Promise.resolve({
        signature: scene(10),
        readFrom: "canvas",
        encode: () => Promise.resolve(new Blob()),
      }),
    ),
    setVideo: vi.fn(),
    cutCrop: vi.fn<FrameCodec["cutCrop"]>(() => Promise.resolve(crop)),
    encodeFrame: vi.fn<FrameCodec["encodeFrame"]>(() =>
      Promise.resolve(new Blob()),
    ),
  };
  const worker = createRemoteWorker({ local, client, codec });
  const replies: WorkerResponse[] = [];
  worker.onmessage = (event) => {
    replies.push(event.data as WorkerResponse);
  };
  const detect = (overrides: Partial<DetectRequest> = {}) => {
    const request: DetectRequest = {
      type: "detect",
      frame: fakeFrame(),
      confidenceThreshold: 0.5,
      includeCrop: false,
      ...overrides,
    };
    worker.postMessage(request, [request.frame]);
    return request;
  };
  return {
    local: { ...local, postMessage, terminate },
    forward: (data: WorkerResponse) =>
      local.onmessage?.(new MessageEvent("message", { data })),
    client,
    codec,
    crop,
    worker,
    replies,
    detect,
  };
};

/** Let every promise the scan is chained on settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createRemoteWorker", () => {
  it("leaves everything but frames to the local worker", () => {
    const { worker, local, client } = setup();
    worker.postMessage({ type: "probe" });
    worker.postMessage({ type: "load" });
    expect(local.postMessage).toHaveBeenCalledTimes(2);
    expect(client.scan).not.toHaveBeenCalled();
  });

  it("passes the local worker's messages through", () => {
    const { forward, replies } = setup();
    forward({ type: "ready" });
    expect(replies).toEqual([{ type: "ready" }]);
  });

  it("scans locally while no host is ready", async () => {
    const { detect, local, client, replies } = setup({ ready: false });
    const request = detect();
    await settle();
    expect(client.scan).not.toHaveBeenCalled();
    expect(local.postMessage).toHaveBeenCalledWith(request, [request.frame]);
    expect(replies).toEqual([]);
  });

  it("answers a frame with the host's detections, marked remote", async () => {
    const { detect, local, replies } = setup();
    const { frame } = detect();
    await settle();
    expect(local.postMessage).not.toHaveBeenCalled();
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({
      type: "detections",
      detections: [detection],
      remote: true,
    });
    expect(frame.close).toHaveBeenCalled();
  });

  it("reports an answered frame's stages, with the host's own timing", async () => {
    const { detect, client } = setup();
    const host = { decodeMs: 4, totalMs: 30 };
    client.scan.mockResolvedValueOnce({ ...replyWith(), host });
    detect();
    await settle();
    expect(client.report).toHaveBeenCalledTimes(1);
    expect(client.report.mock.calls[0][0]).toMatchObject({
      host,
      model: replyWith().timing,
    });
  });

  it("sends the host the last answered frame's stages with the next frame", async () => {
    const { detect, client } = setup();
    detect({ forceScan: true });
    await settle();
    detect({ forceScan: true });
    await settle();
    expect(client.scan.mock.calls[0][1].last).toBeUndefined();
    expect(client.scan.mock.calls[1][1].last).toBe(
      client.report.mock.calls[0][0],
    );
  });

  it("answers a full-height square from the video stream, sending nothing", async () => {
    const { detect, client, codec, replies } = setup();
    client.videoMode.mockReturnValue(true);
    client.streaming.mockReturnValue(true);
    const center = { x: 0.25, y: 0.5 };
    const { frame } = detect({ center });
    await settle();
    expect(client.latest).toHaveBeenCalledWith(center, 0.5);
    expect(codec.readInput).not.toHaveBeenCalled();
    expect(client.scan).not.toHaveBeenCalled();
    expect(replies[0]).toMatchObject({
      type: "detections",
      detections: [detection],
      remote: true,
    });
    expect(client.report.mock.calls[0][0]).toMatchObject({
      video: { width: 960, height: 540 },
    });
    expect(frame.close).toHaveBeenCalled();
  });

  it("scans a full-height square here, never as a picture, until the stream answers", async () => {
    const { detect, client, local } = setup();
    client.videoMode.mockReturnValue(true);
    const center = { x: 0.75, y: 0.5 };
    const request = detect({ center });
    await settle();
    expect(client.scan).not.toHaveBeenCalled();
    expect(client.latest).not.toHaveBeenCalled();
    expect(client.watch).toHaveBeenCalledWith(center, 0.5);
    expect(local.postMessage).toHaveBeenCalledWith(request, [request.frame]);
  });

  it("still sends a closer look as a picture while video is streaming", async () => {
    const { detect, client } = setup();
    client.videoMode.mockReturnValue(true);
    client.streaming.mockReturnValue(true);
    detect({ side: 700 });
    await settle();
    expect(client.latest).not.toHaveBeenCalled();
    expect(client.scan).toHaveBeenCalledTimes(1);
  });

  it("scans a frame here when the video stream does not answer it", async () => {
    const { detect, client, local, replies } = setup();
    client.videoMode.mockReturnValue(true);
    client.streaming.mockReturnValue(true);
    client.latest.mockRejectedValueOnce(new Error("NO_VIDEO"));
    const request = detect();
    await settle();
    expect(replies).toEqual([]);
    expect(local.postMessage).toHaveBeenCalledTimes(1);
    expect(local.postMessage.mock.calls[0][0]).toMatchObject({
      type: "detect",
      frame: request.frame,
      forceScan: true,
    });
  });

  it("hands the same frame to the local worker when the host fails it", async () => {
    const { detect, local, client, replies } = setup();
    client.scan.mockRejectedValueOnce(new Error("timeout"));
    const request = detect();
    await settle();
    expect(client.report).not.toHaveBeenCalled();
    expect(replies).toEqual([]);
    expect(local.postMessage).toHaveBeenCalledTimes(1);
    const [forwarded, transfer] = local.postMessage.mock.calls[0];
    expect(forwarded).toMatchObject({ type: "detect", frame: request.frame });
    expect(transfer).toEqual([request.frame]);
    // Still the local worker's to close, so not closed here.
    expect(request.frame.close).not.toHaveBeenCalled();
  });

  it("cuts the contact from a whole frame and hands it over", async () => {
    const { detect, replies, crop, codec } = setup();
    const { frame } = detect({ includeCrop: true });
    await settle();
    expect(codec.cutCrop).toHaveBeenCalledWith(frame, detection.box);
    expect(replies[0]).toMatchObject({
      crop: { image: crop, detectionIndex: 0 },
    });
  });

  it("cuts no contact from a pre-cropped frame", async () => {
    const { detect, replies, codec } = setup();
    detect({ includeCrop: true, source: { width: 1280, height: 720 } });
    await settle();
    expect(codec.cutCrop).not.toHaveBeenCalled();
    expect(replies[0]).toMatchObject({ type: "detections" });
  });

  it("skips a frame that has not moved since the last one the host scanned", async () => {
    const { detect, client, replies } = setup();
    detect();
    await settle();
    const { frame } = detect();
    await settle();
    expect(client.scan).toHaveBeenCalledTimes(1);
    expect(replies[1]).toMatchObject({ type: "scan-skipped", remote: true });
    expect(frame.close).toHaveBeenCalled();
  });

  it("sends a frame that moved, and one the engine forces", async () => {
    const { detect, client, codec } = setup();
    detect();
    await settle();
    codec.readInput.mockResolvedValueOnce({
      signature: scene(10, 3),
      readFrom: "canvas",
      encode: () => Promise.resolve(new Blob()),
    });
    detect();
    await settle();
    expect(client.scan).toHaveBeenCalledTimes(2);
    detect({ forceScan: true });
    await settle();
    expect(client.scan).toHaveBeenCalledTimes(3);
  });

  it("compares each view only against its own last scan", async () => {
    const { detect, client } = setup();
    detect({ center: { x: 0.25, y: 0.5 } });
    await settle();
    detect({ center: { x: 0.75, y: 0.5 } });
    await settle();
    expect(client.scan).toHaveBeenCalledTimes(2);
  });

  it("emits nothing and closes what it holds when terminated mid-scan", async () => {
    const { detect, client, worker, local, replies } = setup();
    const pending = deferredScan();
    client.scan.mockReturnValueOnce(pending.promise);
    const { frame } = detect();
    await settle();
    worker.terminate();
    pending.resolve(replyWith());
    await settle();
    expect(local.terminate).toHaveBeenCalled();
    expect(replies).toEqual([]);
    expect(frame.close).toHaveBeenCalled();
    expect(local.postMessage).not.toHaveBeenCalled();
  });

  it("does not hand a failed frame to a terminated local worker", async () => {
    const { detect, client, worker, local } = setup();
    const pending = deferredScan();
    client.scan.mockReturnValueOnce(pending.promise);
    const { frame } = detect();
    await settle();
    worker.terminate();
    pending.reject(new Error("timeout"));
    await settle();
    expect(local.postMessage).not.toHaveBeenCalled();
    expect(frame.close).toHaveBeenCalled();
  });

  it("closes a contact cut after the worker was terminated", async () => {
    const { detect, codec, crop, worker, replies } = setup();
    let finishCrop!: (image: ImageBitmap) => void;
    codec.cutCrop.mockReturnValueOnce(
      new Promise((resolve) => {
        finishCrop = resolve;
      }),
    );
    detect({ includeCrop: true });
    await settle();
    worker.terminate();
    finishCrop(crop);
    await settle();
    expect(replies).toEqual([]);
    expect(crop.close).toHaveBeenCalled();
  });
});
