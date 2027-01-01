import { isBoolean, isNumber, isPlainObject, isString } from "remeda";
import { isDetectionClass, isDetectionModel } from "@/lib/detectionModels";
import type { DetectionClass, DetectionModel } from "@/lib/detectionModels";
import { isOnnxMetadata } from "@/lib/onnxMetadata";
import { isOperationProfile } from "@/lib/operationProfile";
import type { OperationProfile } from "@/lib/operationProfile";
import type { OnnxMetadata } from "@/lib/onnxMetadata";
import type { RawDetection } from "@/types";
import { isRawDetection } from "@/types";
import type { FramePoint } from "./inference";

/**
 * WEBGPU_UNSUPPORTED comes from the GPU probe, before any weights are fetched,
 * and is terminal: there is no CPU path to fall back to.
 *
 * GPU_DEVICE_LOST is the device behind a loaded session being lost, which WebKit
 * can do by killing its GPU process under a healthy page. Naming it is what
 * separates that from an OS kill, which reports nothing at all.
 */
export type DetectionErrorCode =
  | "WEBGPU_UNSUPPORTED"
  | "MODEL_LOAD_FAILED"
  | "INFERENCE_FAILED"
  | "GPU_DEVICE_LOST"
  | "WORKER_CRASHED";

const DETECTION_ERROR_CODES: readonly DetectionErrorCode[] = [
  "WEBGPU_UNSUPPORTED",
  "MODEL_LOAD_FAILED",
  "INFERENCE_FAILED",
  "GPU_DEVICE_LOST",
  "WORKER_CRASHED",
];

export const isDetectionErrorCode = (
  value: unknown,
): value is DetectionErrorCode => {
  return (
    isString(value) &&
    DETECTION_ERROR_CODES.includes(value as DetectionErrorCode)
  );
};

export class DetectionError extends Error {
  readonly code: DetectionErrorCode;

  constructor(code: DetectionErrorCode) {
    super(code);
    this.name = "DetectionError";
    this.code = code;
  }
}

export const isDetectionError = (error: unknown): error is DetectionError => {
  return error instanceof DetectionError;
};

/**
 * Bounded classification of a device loss, mirroring GPUDeviceLostReason. Kept
 * apart from `detail`'s free text because this travels into the crash sentinel's
 * log, which only ever ships bounded values.
 */
export type GpuDeviceLostReason = "unknown" | "destroyed";

const GPU_DEVICE_LOST_REASONS: readonly GpuDeviceLostReason[] = [
  "unknown",
  "destroyed",
];

export const isGpuDeviceLostReason = (
  value: unknown,
): value is GpuDeviceLostReason =>
  isString(value) &&
  GPU_DEVICE_LOST_REASONS.includes(value as GpuDeviceLostReason);

export type WorkerRequest =
  /**
   * Can this device run the detector? Sent as soon as the worker exists, ahead
   * of `load`, so an unsupported device is turned away before the camera ask and
   * before a byte of the model is fetched. Answered only on failure.
   */
  | { type: "probe" }
  /**
   * Build a session for this model entry, downloading its weights if they are
   * not cached. The entry travels on the message because a worker has no
   * localStorage to read the selection from; an omitted entry loads
   * DEFAULT_MODEL, keeping a recycle safe whatever storage does.
   */
  | {
      type: "load";
      model?: DetectionModel;
      /**
       * Build the session with profiling on and report per-operation timing
       * after its first scans. Decided at load because the runtime's console
       * output has to be intercepted before the runtime starts.
       */
      profile?: boolean;
    }
  | {
      type: "detect";
      frame: ImageBitmap;
      /**
       * Whether to cut the top detection out of the frame. Defaults to true;
       * false when the contact card is off, so no image is produced.
       */
      includeCrop?: boolean;
      /**
       * Whether to send back the whole frame as a JPEG when it holds a detection,
       * for saving as training data. Ignored for a pre-cropped frame, which is
       * the model's input rather than the picture the boxes are normalized to.
       */
      includeFrame?: boolean;
      /**
       * Whether that frame comes back even with nothing detected in it, for a
       * second look saved because it found nothing.
       */
      includeEmptyFrame?: boolean;
      /**
       * Where the square fed to the model is centered, in full-frame normalized coordinates;
       * the frame's middle when absent. Also keys the scene-change baseline, so
       * a view is only ever compared against its own last scan.
       */
      center?: FramePoint;
      /** Edge of that square in frame pixels; the whole short edge when absent. */
      side?: number;
      /**
       * Size of the video frame `frame` was cut from, present only when the sender
       * already cropped and scaled. The worker then scales the bitmap straight on
       * and maps boxes through these dimensions, so detections stay in full-frame
       * coordinates either way.
       */
      source?: { width: number; height: number };
      /**
       * Minimum confidence for this frame's decode, filtered inside the worker.
       * Required: the worker holds no threshold of its own to fall back on.
       */
      confidenceThreshold: number;
      /**
       * Run inference whatever the scene-change gate makes of the frame. The
       * worker measures the movement, but the sender decides when skipping has
       * gone on too long, because only the sender knows when scanning last
       * produced a real answer and when a pause interrupted it.
       */
      forceScan?: boolean;
    };

/** Whether a value carries usable pixel dimensions for a captured frame. */
export const isFrameSize = (
  value: unknown,
): value is { width: number; height: number } =>
  isPlainObject(value) &&
  isNumber(value.width) &&
  isNumber(value.height) &&
  value.width > 0 &&
  value.height > 0;

export const isFramePoint = (value: unknown): value is FramePoint =>
  isPlainObject(value) && isNumber(value.x) && isNumber(value.y);

export const isWorkerRequest = (value: unknown): value is WorkerRequest => {
  if (!isPlainObject(value)) {
    return false;
  }
  if (value.type === "probe") {
    return true;
  }
  if (value.type === "load") {
    return (
      (value.model === undefined || isDetectionModel(value.model)) &&
      (value.profile === undefined || isBoolean(value.profile))
    );
  }
  return (
    value.type === "detect" &&
    typeof ImageBitmap !== "undefined" &&
    value.frame instanceof ImageBitmap &&
    (value.includeCrop === undefined || isBoolean(value.includeCrop)) &&
    (value.includeFrame === undefined || isBoolean(value.includeFrame)) &&
    (value.includeEmptyFrame === undefined ||
      isBoolean(value.includeEmptyFrame)) &&
    (value.center === undefined || isFramePoint(value.center)) &&
    (value.side === undefined || isNumber(value.side)) &&
    (value.source === undefined || isFrameSize(value.source)) &&
    isNumber(value.confidenceThreshold) &&
    (value.forceScan === undefined || isBoolean(value.forceScan))
  );
};

export type ModelFileProgress = { file: string; loaded: number; total: number };

const isModelFileProgress = (value: unknown): value is ModelFileProgress => {
  return (
    isPlainObject(value) &&
    isString(value.file) &&
    isNumber(value.loaded) &&
    isNumber(value.total)
  );
};

/** Per-frame timing (milliseconds) reported alongside detections for debug. */
export type FrameTiming = {
  preprocessMs: number;
  inferenceMs: number;
  decodeMs: number;
};

export const isFrameTiming = (value: unknown): value is FrameTiming => {
  return (
    isPlainObject(value) &&
    isNumber(value.preprocessMs) &&
    isNumber(value.inferenceMs) &&
    isNumber(value.decodeMs)
  );
};

/**
 * Cutout of the highest-scoring detection, cropped from the exact frame
 * inference ran on, which the main thread never sees.
 */
export type DetectionCrop = {
  image: ImageBitmap;
  /** Index into the message's detections array of the cropped detection. */
  detectionIndex: number;
};

const isDetectionCrop = (value: unknown): value is DetectionCrop => {
  return (
    isPlainObject(value) &&
    typeof ImageBitmap !== "undefined" &&
    value.image instanceof ImageBitmap &&
    isNumber(value.detectionIndex)
  );
};

/**
 * How the backend came up and what the weights say about themselves, reported
 * once per worker after `load`. The GPU probe's verdict is not here: a device
 * that fails it never reaches this message, so anything reading a probe is
 * already running on WebGPU.
 */
export type BackendProbe = {
  /** InferenceSession.create failure message for the WebGPU attempt, if any. */
  sessionError?: string;
  /**
   * Whether the session runs with graph capture. False covers both the flag
   * being off and the attempt failing; `graphCaptureError` distinguishes them.
   */
  graphCapture: boolean;
  /** Failure message from the graph-capture attempt when it fell back. */
  graphCaptureError?: string;
  /**
   * `self.crossOriginIsolated` in the worker. False means no SharedArrayBuffer,
   * so the wasm runtime is stuck at one thread whatever `threads` says.
   */
  crossOriginIsolated: boolean;
  /** Threads configured for the wasm runtime hosting the execution provider. */
  threads: number;
  /**
   * Version of the onnxruntime-web build the worker actually loaded, which a
   * cached worker chunk can leave behind the one the page was built with.
   */
  runtimeVersion?: string;
  /**
   * What the loaded file says about itself, the one way to tell which weights a
   * device is running: a `release_tag` disagreeing with the entry's pinned
   * revision means a cache is serving something else.
   */
  modelFile?: OnnxMetadata;
};

const isBackendProbe = (value: unknown): value is BackendProbe => {
  return (
    isPlainObject(value) &&
    (value.sessionError === undefined || isString(value.sessionError)) &&
    isBoolean(value.graphCapture) &&
    (value.graphCaptureError === undefined ||
      isString(value.graphCaptureError)) &&
    isBoolean(value.crossOriginIsolated) &&
    isNumber(value.threads) &&
    (value.runtimeVersion === undefined || isString(value.runtimeVersion)) &&
    (value.modelFile === undefined || isOnnxMetadata(value.modelFile))
  );
};

/**
 * What the load produced, read off the built session rather than declared.
 * Reported on `ready` so the add flow can show what a candidate checkpoint
 * detects before anyone commits to running it.
 */
export type LoadedSummary = {
  headWidth: number;
  classes: readonly DetectionClass[];
};

const isLoadedSummary = (value: unknown): value is LoadedSummary =>
  isPlainObject(value) &&
  isNumber(value.headWidth) &&
  Array.isArray(value.classes) &&
  value.classes.every(isDetectionClass);

export type WorkerResponse =
  | { type: "model-load-start"; fromCache: boolean }
  | { type: "model-progress"; progress: ModelFileProgress }
  /**
   * The weights finished streaming, before a session is built from them. Sent
   * only for an actual download, so downloads can be counted separately from
   * sessions that started from cached bytes.
   */
  | { type: "model-downloaded"; durationMs: number }
  | { type: "backend-probe"; probe: BackendProbe }
  /**
   * `wasmHeapBytes`, here and on both scan replies, is the runtime's heap size,
   * the sentinel's prime suspect for an iOS memory kill. On `ready` it is the
   * post-load baseline, separating loading's cost from scanning's growth.
   */
  | { type: "ready"; loaded?: LoadedSummary; wasmHeapBytes?: number }
  | {
      type: "detections";
      detections: RawDetection[];
      timing: FrameTiming;
      crop?: DetectionCrop;
      /**
       * The frame these detections came from, JPEG-encoded. A Blob rather than a
       * bitmap so nothing downstream has to close it.
       */
      frame?: Blob;
      wasmHeapBytes?: number;
      /**
       * How far the gate measured this frame from the last one scanned. On results
       * as well as skips, so the threshold can be read from both sides.
       */
      sceneDelta?: number;
      /**
       * Set when a paired computer ran the model, not this device. Pacing reads
       * it: the rest between scans exists for this device's GPU, which a remote
       * scan never touched.
       */
      remote?: boolean;
    }
  /**
   * The frame was close enough to the last one scanned that the model did not
   * run. A reply in its own right rather than an empty `detections`, which would
   * age the coasting tracker and decay the meter: a scene that did not change
   * cannot have lost the vehicle the last real scan found.
   */
  | {
      type: "scan-skipped";
      gateMs: number;
      delta: number;
      wasmHeapBytes?: number;
      /** Set when the frame was headed for a paired computer; see `detections`. */
      remote?: boolean;
    }
  /** Sent once per profiled session, after its first scans. */
  | { type: "operation-profile"; profile: OperationProfile }
  | {
      type: "worker-error";
      code: DetectionErrorCode;
      /**
       * What the platform said about the failure, today only for
       * GPU_DEVICE_LOST. Diagnostic only: nothing branches on it, it rides to
       * analytics so a field failure names its own cause rather than arriving as
       * a bare code.
       */
      detail?: string;
      /**
       * The bounded loss classification, the one part of a loss the crash
       * sentinel's log may carry, so a page killed moments after the GPU process
       * dies still names the loss at the next launch.
       */
      reason?: GpuDeviceLostReason;
    };

export const isWorkerResponse = (value: unknown): value is WorkerResponse => {
  if (!isPlainObject(value)) {
    return false;
  }
  switch (value.type) {
    case "model-load-start":
      return isBoolean(value.fromCache);
    case "model-progress":
      return isModelFileProgress(value.progress);
    case "model-downloaded":
      return isNumber(value.durationMs);
    case "backend-probe":
      return isBackendProbe(value.probe);
    case "ready":
      return (
        (value.loaded === undefined || isLoadedSummary(value.loaded)) &&
        (value.wasmHeapBytes === undefined || isNumber(value.wasmHeapBytes))
      );
    case "detections":
      return (
        Array.isArray(value.detections) &&
        value.detections.every(isRawDetection) &&
        isFrameTiming(value.timing) &&
        (value.crop === undefined || isDetectionCrop(value.crop)) &&
        (value.frame === undefined ||
          (typeof Blob !== "undefined" && value.frame instanceof Blob)) &&
        (value.sceneDelta === undefined || isNumber(value.sceneDelta)) &&
        (value.wasmHeapBytes === undefined || isNumber(value.wasmHeapBytes)) &&
        (value.remote === undefined || isBoolean(value.remote))
      );
    case "operation-profile":
      return isOperationProfile(value.profile);
    case "scan-skipped":
      return (
        isNumber(value.gateMs) &&
        isNumber(value.delta) &&
        (value.wasmHeapBytes === undefined || isNumber(value.wasmHeapBytes)) &&
        (value.remote === undefined || isBoolean(value.remote))
      );
    case "worker-error":
      return (
        isDetectionErrorCode(value.code) &&
        (value.detail === undefined || isString(value.detail)) &&
        (value.reason === undefined || isGpuDeviceLostReason(value.reason))
      );
    default:
      return false;
  }
};
