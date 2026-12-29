import { isBoolean, isNumber, isPlainObject, isString } from "remeda";
import { isDetectionModel } from "@/lib/detectionModels";
import type { DetectionModel } from "@/lib/detectionModels";
import type { Size } from "@/lib/detection";
import { isRawDetection } from "@/types";
import type { RawDetection } from "@/types";
import type { FramePoint } from "@/workers/detection/inference";
import {
  isDetectionErrorCode,
  isFramePoint,
  isFrameSize,
  isFrameTiming,
} from "@/workers/detection/types";
import type {
  DetectionErrorCode,
  FrameTiming,
} from "@/workers/detection/types";

export type RemoteHello = { model: DetectionModel };

export const isRemoteHello = (value: unknown): value is RemoteHello =>
  isPlainObject(value) && isDetectionModel(value.model);

export type RemoteHostStatus = {
  ready: boolean;
  /** `modelKey` of the model the host has loaded or is loading. */
  model?: string;
  error?: DetectionErrorCode;
};

export const isRemoteHostStatus = (value: unknown): value is RemoteHostStatus =>
  isPlainObject(value) &&
  isBoolean(value.ready) &&
  (value.model === undefined || isString(value.model)) &&
  (value.error === undefined || isDetectionErrorCode(value.error));

/**
 * What travels beside a frame: where on the camera frame its square was cut
 * from, so the host's boxes come back in full-frame coordinates.
 */
export type RemoteScanMeta = {
  center?: FramePoint;
  side?: number;
  /** Size of the camera frame the square was cut from. */
  source: Size;
  confidenceThreshold: number;
};

export const isRemoteScanMeta = (value: unknown): value is RemoteScanMeta =>
  isPlainObject(value) &&
  (value.center === undefined || isFramePoint(value.center)) &&
  (value.side === undefined || isNumber(value.side)) &&
  isFrameSize(value.source) &&
  isNumber(value.confidenceThreshold);

export type RemoteScanReply = {
  detections: RawDetection[];
  timing: FrameTiming;
};

export const isRemoteScanReply = (value: unknown): value is RemoteScanReply =>
  isPlainObject(value) &&
  Array.isArray(value.detections) &&
  value.detections.every(isRawDetection) &&
  isFrameTiming(value.timing);

/** NO_HOST: nothing is ready to take the frame. BAD_REPLY: the answer was not one. */
export type RemoteScanErrorCode = "NO_HOST" | "BAD_REPLY";

export class RemoteScanError extends Error {
  readonly code: RemoteScanErrorCode;

  constructor(code: RemoteScanErrorCode) {
    super(code);
    this.name = "RemoteScanError";
    this.code = code;
  }
}

export const isRemoteScanError = (error: unknown): error is RemoteScanError =>
  error instanceof RemoteScanError;

/** A phone's link to its paired host. */
export type RemoteClient = {
  /** Whether a host has the model loaded and is reachable right now. */
  ready: () => boolean;
  /**
   * Send one frame and wait for its detections. Rejects when there is no host,
   * the host does not answer in time, or it answers with something else; the
   * link then counts as down until the host reports ready again.
   */
  scan: (jpeg: Blob, meta: RemoteScanMeta) => Promise<RemoteScanReply>;
  /**
   * Where the link stands, as one line for the debug overlay: the step it is
   * stuck on is the only way to tell a blocked network from a host still loading.
   */
  describe: () => string;
  /** Join the pairing's room; the returned function leaves it. */
  connect: () => () => void;
};
