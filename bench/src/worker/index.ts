/// <reference lib="webworker" />
import { env } from "onnxruntime-web/webgpu";
import { CONFIDENCE_THRESHOLD } from "@/lib/detection";
import { DEFAULT_MODEL } from "@/lib/detectionModels";
import type { LoadedModel } from "@/lib/detectionModels";
import { readOnnxMetadata } from "@/lib/onnxMetadata";
import { parseOperationProfile } from "@/lib/operationProfile";
import { sceneSignature } from "@/lib/sceneChange";
import { INPUT_SIZE, WASM_THREAD_CAP } from "@/workers/detection/consts";
import {
  decodeDetections,
  ensureCapacity,
  preprocess,
  resolveLoadedModel,
} from "@/workers/detection/inference";
import { parseNodeProfile } from "../nodeProfile";
import {
  BENCH_MODEL_CACHE,
  BYTES_PER_MB,
  PERTURB_LOGIT,
  PROFILE_SAMPLE_EVENTS,
  PROGRESS_INTERVAL_MS,
  RECORDED_LIMITS,
} from "./consts";
import { createEngineRunner } from "./engineRunner";
import { createOrtRunner, describeError } from "./ortRunner";
import type {
  GpuProbe,
  LoadedInfo,
  ProfileReply,
  Runner,
  RunnerOutput,
  RunnerSpec,
  ScanReply,
  WeightsInfo,
  WorkerReply,
  WorkerRequest,
} from "./types";

declare const self: DedicatedWorkerGlobalScope;

// Same-origin, the files the app build emits; see the app worker's own note.
env.wasm.wasmPaths = __BENCH_ORT_PATH__;

/** The app's thread rule, so the runtime under test is configured identically. */
const wasmThreads = Math.min(
  navigator.hardwareConcurrency || WASM_THREAD_CAP,
  WASM_THREAD_CAP,
);
env.wasm.numThreads = wasmThreads;

const post = (reply: WorkerReply, transfer: Transferable[] = []) => {
  self.postMessage(reply, transfer);
};

// The app's hot-path buffers, allocated once for the same reason.
const inputCanvas = new OffscreenCanvas(INPUT_SIZE, INPUT_SIZE);
const inputContext = inputCanvas.getContext("2d", { willReadFrequently: true });
const inputBuffer = new Float32Array(3 * INPUT_SIZE * INPUT_SIZE);

let runner: Runner | undefined;
let loadedModel: LoadedModel | undefined;

/**
 * The app's `probeWebGpu`, plus what it found. `waiveShaderF16` lets a machine
 * without the feature run an fp32 file; it exists for testing this page and
 * says nothing about whether the app would run there.
 */
const probe = async (waiveShaderF16: boolean): Promise<GpuProbe> => {
  const base = {
    shaderF16: false,
    f16Waived: false,
    features: [],
    limits: {},
    crossOriginIsolated: self.crossOriginIsolated,
    wasmThreads,
    hardwareConcurrency: navigator.hardwareConcurrency,
    ortVersion: env.versions.web ?? __ORT_VERSION__,
  };
  if (!("gpu" in navigator) || !navigator.gpu) {
    return {
      ...base,
      supported: false,
      reason: "This browser has no WebGPU, which the detector needs.",
    };
  }
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      return {
        ...base,
        supported: false,
        reason: "WebGPU is present but gave no graphics adapter.",
      };
    }
    const shaderF16 = adapter.features.has("shader-f16");
    const { vendor, architecture, device, description } = adapter.info;
    const found = {
      ...base,
      shaderF16,
      adapter: { vendor, architecture, device, description },
      features: [...adapter.features].sort(),
      limits: Object.fromEntries(
        RECORDED_LIMITS.map((name) => [name, adapter.limits[name]]),
      ),
    };
    if (!shaderF16 && !waiveShaderF16) {
      return {
        ...found,
        supported: false,
        reason:
          "This GPU lacks the shader-f16 feature, which the half-precision model file needs. The app does not run here either.",
      };
    }
    const gpuDevice = await adapter.requestDevice();
    // Release the probe device; onnxruntime-web acquires its own.
    gpuDevice.destroy();
    return { ...found, supported: true, f16Waived: !shaderF16 };
  } catch (error) {
    return {
      ...base,
      supported: false,
      reason: `WebGPU failed to start: ${describeError(error)}`,
    };
  }
};

const matchCached = async (url: string): Promise<Response | undefined> => {
  if (!("caches" in self)) {
    return undefined;
  }
  try {
    return await caches.match(url);
  } catch {
    return undefined;
  }
};

/**
 * The weights, from CacheStorage when any cache holds them (this page's own or
 * the app's, when its service worker controls this page) and from the network
 * otherwise, streamed into one preallocated buffer as the app does.
 */
const fetchWeights = async (
  url: string,
  onProgress: (text: string) => void,
): Promise<{ weights: Uint8Array<ArrayBuffer>; info: WeightsInfo }> => {
  const start = performance.now();
  const cached = await matchCached(url);
  if (cached) {
    onProgress("Reading the model from this phone's cache");
    const weights = new Uint8Array(await cached.arrayBuffer());
    return {
      weights,
      info: {
        url,
        bytes: weights.byteLength,
        fromCache: true,
        downloadMs: performance.now() - start,
      },
    };
  }
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Model download failed with status ${response.status}`);
  }
  const total = Number(response.headers.get("Content-Length")) || 0;
  const reader = response.body.getReader();
  let buffer = new Uint8Array(total);
  let loaded = 0;
  let lastReport = 0;
  const megabytes = (bytes: number) => (bytes / BYTES_PER_MB).toFixed(1);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer = ensureCapacity(buffer, loaded, loaded + value.byteLength);
    buffer.set(value, loaded);
    loaded += value.byteLength;
    if (performance.now() - lastReport > PROGRESS_INTERVAL_MS) {
      lastReport = performance.now();
      onProgress(
        total > 0
          ? `Downloading the model: ${megabytes(loaded)} of ${megabytes(total)} MB`
          : `Downloading the model: ${megabytes(loaded)} MB`,
      );
    }
  }
  const weights =
    loaded === buffer.byteLength ? buffer : buffer.subarray(0, loaded);
  try {
    // The app's service worker may have stored it on the way through.
    if ("caches" in self && !(await matchCached(url))) {
      const cache = await caches.open(BENCH_MODEL_CACHE);
      await cache.put(url, new Response(weights));
    }
  } catch {
    // A full disk costs a second download next time, nothing more.
  }
  return {
    weights,
    info: {
      url,
      bytes: loaded,
      fromCache: false,
      downloadMs: performance.now() - start,
    },
  };
};

/** Test only: plant one confident detection the other path will not have. */
const perturbed = (inner: Runner): Runner => ({
  ...inner,
  run: async (input) => {
    const output = await inner.run(input);
    const dets = new Float32Array(output.dets);
    const labels = new Float32Array(output.labels);
    dets.set([0.5, 0.5, 0.2, 0.2]);
    labels[1] = PERTURB_LOGIT;
    return { ...output, dets, labels };
  },
});

const buildRunner = (spec: RunnerSpec, profile: boolean): Runner => {
  const built =
    spec.kind === "engine"
      ? createEngineRunner(spec)
      : createOrtRunner(spec, profile);
  return spec.perturb ? perturbed(built) : built;
};

const load = async (
  id: number,
  modelUrl: string,
  spec: RunnerSpec,
  profile: boolean,
): Promise<LoadedInfo> => {
  const progress = (text: string) => post({ id, type: "progress", text });
  const { weights, info: weightsInfo } = await fetchWeights(modelUrl, progress);
  // Class names come from the file, as in the app; the registry entry only
  // rides along, so the default stands in for any model.
  const metadata = readOnnxMetadata(weights);
  progress(`Building ${spec.id} and compiling its shaders`);
  const built = buildRunner(spec, profile);
  const info = await built.load(weights);
  runner = built;
  loadedModel = resolveLoadedModel(info.labelsDims, DEFAULT_MODEL, metadata);
  return {
    ...info,
    headWidth: loadedModel.headWidth,
    classes: loadedModel.classes,
    weights: weightsInfo,
  };
};

/**
 * One scan, staged as the app's `detect` stages a pre-cropped frame: draw onto
 * the 512 canvas, read back, normalize, run, decode. The scene-change signature
 * is computed and thrown away, which is what the app's forced scans cost; every
 * scan here has to reach the model.
 */
const scan = async (frame: ImageBitmap): Promise<ScanReply> => {
  try {
    if (!runner || !loadedModel || !inputContext) {
      throw new Error("Scan requested before a runner was loaded");
    }
    const preprocessStart = performance.now();
    inputContext.drawImage(
      frame,
      0,
      0,
      frame.width,
      frame.height,
      0,
      0,
      INPUT_SIZE,
      INPUT_SIZE,
    );
    const imageData = inputContext.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE);
    sceneSignature(imageData);
    const inputData = preprocess(imageData, inputBuffer);
    const preprocessMs = performance.now() - preprocessStart;

    const inferenceStart = performance.now();
    const output: RunnerOutput = await runner.run(inputData);
    const inferenceMs = performance.now() - inferenceStart;

    const decodeStart = performance.now();
    const detections = decodeDetections(
      output.dets,
      output.labels,
      CONFIDENCE_THRESHOLD,
      loadedModel,
    );
    const decodeMs = performance.now() - decodeStart;
    return {
      preprocessMs,
      inferenceMs,
      decodeMs,
      stageMs: output.stageMs,
      detectionCount: detections.length,
      // Copies: the runtime may reuse or own what it handed back.
      dets: new Float32Array(output.dets),
      labels: new Float32Array(output.labels),
    };
  } finally {
    frame.close();
  }
};

/** A GPU event as the runtime prints it, whatever spacing it uses. */
const GPU_EVENT_LINE = /"pid"\s*:\s*-1\b/;

const endProfile = (): ProfileReply => {
  const lines = runner?.endProfile?.() ?? [];
  return {
    nodes: parseNodeProfile(lines),
    operations: parseOperationProfile(lines),
    sampleEvents: lines
      .filter((line) => GPU_EVENT_LINE.test(line))
      .slice(0, PROFILE_SAMPLE_EVENTS),
    lineCount: lines.length,
  };
};

const handle = async (request: WorkerRequest) => {
  const { id } = request;
  try {
    switch (request.type) {
      case "probe":
        post({ id, type: "probe", probe: await probe(request.waiveShaderF16) });
        return;
      case "load":
        post({
          id,
          type: "load",
          info: await load(id, request.modelUrl, request.spec, request.profile),
        });
        return;
      case "scan": {
        const reply = await scan(request.frame);
        post({ id, type: "scan", scan: reply }, [
          reply.dets.buffer,
          reply.labels.buffer,
        ]);
        return;
      }
      case "end-profile":
        post({ id, type: "end-profile", profile: endProfile() });
        return;
      case "dispose": {
        const current = runner;
        runner = undefined;
        await current?.dispose();
        post({ id, type: "dispose" });
        return;
      }
    }
  } catch (error) {
    post({ id, type: "error", message: describeError(error) });
  }
};

// Requests are answered in order; the page never sends two at once.
self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  void handle(event.data);
};
