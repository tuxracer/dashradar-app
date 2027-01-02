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
  /** Set while the host is writing the phone's video to its disk. */
  recording?: boolean;
};

export const isRemoteHostStatus = (value: unknown): value is RemoteHostStatus =>
  isPlainObject(value) &&
  isBoolean(value.ready) &&
  (value.model === undefined || isString(value.model)) &&
  (value.error === undefined || isDetectionErrorCode(value.error)) &&
  (value.recording === undefined || isBoolean(value.recording));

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
  /**
   * Where the time went on the last frame the host answered, which only the
   * phone can add up. It rides with the next frame so the host can show it.
   */
  last?: RemoteScanStages;
  /** Set when the frame came in pieces: the request carries the last of `count`. */
  pieces?: { id: number; count: number };
};

/** What travels beside one of a frame's earlier pieces. */
export type RemotePieceMeta = {
  /** Which frame, matching the `pieces.id` its last piece arrives with. */
  id: number;
  /** Where this piece goes in the frame, from 0. */
  index: number;
};

export const isRemotePieceMeta = (value: unknown): value is RemotePieceMeta =>
  isPlainObject(value) && isNumber(value.id) && isNumber(value.index);

export const isRemoteScanMeta = (value: unknown): value is RemoteScanMeta =>
  isPlainObject(value) &&
  (value.center === undefined || isFramePoint(value.center)) &&
  (value.side === undefined || isNumber(value.side)) &&
  isFrameSize(value.source) &&
  isNumber(value.confidenceThreshold) &&
  (value.last === undefined || isRemoteScanStages(value.last)) &&
  (value.pieces === undefined ||
    (isPlainObject(value.pieces) &&
      isNumber(value.pieces.id) &&
      isNumber(value.pieces.count)));

/** The host's own clock on one frame, from its arrival to its answer leaving. */
export type RemoteHostTiming = {
  /** Turning the received bytes back into a picture. */
  decodeMs: number;
  /** Arrival to answer, the decode and the model's run included. */
  totalMs: number;
  /** The commit the host is running. */
  build?: string;
  /**
   * For a scan of the video stream: how old the frame was when its answer
   * left, on the host's clock, and which moment that is counted from.
   */
  frameAgeMs?: number;
  frameAgeFrom?: FrameAgeFrom;
};

/**
 * Where a video frame's age starts: when the phone's camera captured it, as
 * the browser works out from the stream's timestamps, or only when it reached
 * the host, where the browser could not say.
 */
export type FrameAgeFrom = "capture" | "arrival";

export const isFrameAgeFrom = (value: unknown): value is FrameAgeFrom =>
  value === "capture" || value === "arrival";

export const isRemoteHostTiming = (value: unknown): value is RemoteHostTiming =>
  isPlainObject(value) &&
  isNumber(value.decodeMs) &&
  isNumber(value.totalMs) &&
  (value.frameAgeMs === undefined || isNumber(value.frameAgeMs)) &&
  (value.frameAgeFrom === undefined || isFrameAgeFrom(value.frameAgeFrom)) &&
  (value.build === undefined || isString(value.build));

export type RemoteScanReply = {
  detections: RawDetection[];
  timing: FrameTiming;
  /** Missing from a host running a build that does not time itself. */
  host?: RemoteHostTiming;
};

export const isRemoteScanReply = (value: unknown): value is RemoteScanReply =>
  isPlainObject(value) &&
  Array.isArray(value.detections) &&
  value.detections.every(isRawDetection) &&
  isFrameTiming(value.timing) &&
  (value.host === undefined || isRemoteHostTiming(value.host));

/**
 * Where one answered frame's time went on this device and on the host. The
 * network's share is not measured directly: it is what is left of `requestMs`
 * once the host's own total is taken out.
 */
export type RemoteScanStages = {
  /** The encoded frame's size. */
  bytes: number;
  /** Drawing the model's square and checking it against the scene gate. */
  readMs: number;
  /** Where the pixels were read from: the camera frame's format, or "canvas". */
  readFrom?: string;
  /** For a camera read: copying the frame out, then shrinking and converting it. */
  copyMs?: number;
  convertMs?: number;
  /** The commit the phone is running, since a stale build reads like a slow one. */
  build?: string;
  encodeMs: number;
  /** The whole wait for the answer: both trips and everything the host did. */
  requestMs: number;
  host?: RemoteHostTiming;
  /** The model's run on the host, as its worker timed it. */
  model: FrameTiming;
  /** The cutout and the saved frame, made here after the answer arrived. */
  finishMs: number;
  /**
   * Set when the answer came from the video stream: the size of the frame the
   * host cut it from. Nothing was read, encoded or sent for it here, and
   * `requestMs` is how long the scan waited for the host's next result.
   */
  video?: Size;
  /** For a video answer: how long it sat on this device before a scan took it. */
  heldMs?: number;
};

export const isRemoteScanStages = (value: unknown): value is RemoteScanStages =>
  isPlainObject(value) &&
  isNumber(value.bytes) &&
  isNumber(value.readMs) &&
  (value.readFrom === undefined || isString(value.readFrom)) &&
  (value.copyMs === undefined || isNumber(value.copyMs)) &&
  (value.convertMs === undefined || isNumber(value.convertMs)) &&
  (value.build === undefined || isString(value.build)) &&
  isNumber(value.encodeMs) &&
  isNumber(value.requestMs) &&
  (value.host === undefined || isRemoteHostTiming(value.host)) &&
  isFrameTiming(value.model) &&
  isNumber(value.finishMs) &&
  (value.video === undefined || isFrameSize(value.video)) &&
  (value.heldMs === undefined || isNumber(value.heldMs));

/** What a phone in video mode asks the host to keep scanning. */
export type RemoteWatch = {
  /** The center of each full-height square, in normalized frame coordinates. */
  centers: FramePoint[];
  confidenceThreshold: number;
};

export const isRemoteWatch = (value: unknown): value is RemoteWatch =>
  isPlainObject(value) &&
  Array.isArray(value.centers) &&
  value.centers.every(isFramePoint) &&
  isNumber(value.confidenceThreshold);

/** One scan of the video stream, pushed by the host as soon as it is done. */
export type RemoteVideoResult = RemoteScanReply & {
  /** `viewKey` of the square that was scanned. */
  key: string;
  /** The size of the video frame the square was cut from. */
  video: Size;
  /** Added on the phone: how long the result waited there for a scan to take it. */
  heldMs?: number;
};

export const isRemoteVideoResult = (
  value: unknown,
): value is RemoteVideoResult =>
  isRemoteScanReply(value) &&
  "key" in value &&
  isString(value.key) &&
  "video" in value &&
  isFrameSize(value.video);

/** What a video stream is carrying right now, from the connection's own stats. */
export type VideoStats = {
  width: number;
  height: number;
  framesPerSecond: number | undefined;
  /** Undefined until two samples exist to measure it between. */
  megabitsPerSecond: number | undefined;
  /** Why the encoder is holding quality back, such as "bandwidth"; sender only. */
  limitedBy: string | undefined;
};

/** NO_HOST: nothing is ready to take the frame. BAD_REPLY: the answer was not one. NO_VIDEO: the host stopped answering from the stream. */
export type RemoteScanErrorCode = "NO_HOST" | "BAD_REPLY" | "NO_VIDEO";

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

/**
 * How far the link has got. searching: nothing has answered in the room yet.
 * connecting: the host was found and the two are opening a connection.
 * loading: connected, and the host is loading the model. failed: an attempt
 * ended without a link; the room keeps trying, so this can still move on.
 */
export type RemoteLinkStep =
  | "off"
  | "searching"
  | "connecting"
  | "loading"
  | "ready"
  | "failed";

/** connect: found but unreachable. host: it cannot run the model. relay: the room itself is unreachable. */
export type RemoteLinkFailure = "connect" | "host" | "relay";

export type RemoteLinkStatus = {
  step: RemoteLinkStep;
  /** Present only while `step` is "failed". */
  failure?: RemoteLinkFailure;
};

/** What `remoteLinkStatus` reads; one snapshot of the client's view of the room. */
export type RemoteLinkFacts = {
  joined: boolean;
  hostReady: boolean;
  /** What a connected host last said about its model, when not ready. */
  hostState: "loading" | "error" | undefined;
  /** Peers with an open connection. */
  peers: number;
  /** The room's last error code, cleared when a host reports ready. */
  roomError: string | undefined;
  /** iceConnectionState of the latest attempt; undefined before any. */
  iceState: string | undefined;
};

/** What the connection attempts on this page gathered and how they went. */
export type IceDetails = {
  /** Attempts that got as far as hearing from the other side. */
  attempts: number;
  /** How many of those ever connected. */
  connectedAttempts: number;
  /** Each iceConnectionState the latest attempt passed through, in order. */
  states: string[];
  /** Address kinds this device offered in the latest attempt, such as "host×2 srflx×1". */
  ours: string;
  /** Address kinds the other side offered. */
  theirs: string;
  /** This device's offered addresses, each with its kind. */
  ourAddresses: string[];
  theirAddresses: string[];
};

/** local: both ends on one network. internet: direct, across it. relay: through a relay server. */
export type ConnectionRoute = "local" | "internet" | "relay";

/** The pair of addresses the open connection settled on, from its own stats. */
export type ConnectionPath = {
  route: ConnectionRoute;
  /** The kind of address each end is using, such as "host" or "srflx". */
  ours: string;
  theirs: string;
  /** "udp" or "tcp", when reported. */
  protocol: string | undefined;
  /** What this device says it is connected over, such as "cellular"; Chromium only. */
  network: string | undefined;
  /** The connection's latest measured round trip, with no frame in it. */
  roundTripMs: number | undefined;
};

/**
 * The raw facts behind a status, shown when someone asks why the link is down.
 * Which kinds of address each side offered is what separates a blocked local
 * network from one that needs a relay.
 */
export type RemoteLinkDetails = {
  /** The room's last error, as it named it. */
  roomError: string | undefined;
  /** What the host said was wrong with its model. */
  hostError: string | undefined;
  /** Whether the host says it is saving the video it is sent. */
  hostRecording: boolean;
  ice: IceDetails;
  /** Frames that fell back to this device since the page loaded. */
  failedScans: number;
  /** The last frame sent: its encoded type, size, and time to encode. */
  lastFrame: { type: string; bytes: number; encodeMs: number } | undefined;
  /** The last frame the host answered, stage by stage. */
  lastScan: RemoteScanStages | undefined;
};

/** A phone's link to its paired host. */
export type RemoteClient = {
  /** Whether a host has the model loaded and is reachable right now. */
  ready: () => boolean;
  /**
   * Send one frame and wait for its detections. Rejects when there is no host,
   * the host does not answer in time, or it answers with something else; the
   * link then counts as down until the host reports ready again.
   */
  scan: (
    frame: Blob,
    meta: RemoteScanMeta,
    /** How long the frame took to encode, kept for the details screen. */
    encodeMs: number,
  ) => Promise<RemoteScanReply>;
  /** Keep an answered frame's stage timings for the details screen. */
  report: (stages: RemoteScanStages) => void;
  /** The camera's stream, which video mode sends; undefined while there is none. */
  setStream: (stream: MediaStream | undefined) => void;
  /** Whether full-view scans are answered from a video stream instead of sent frames. */
  setVideoMode: (on: boolean) => void;
  /**
   * Whether video mode is on. While it is, a full-height square is never sent
   * as a picture: it is answered from the stream or scanned on this device.
   */
  videoMode: () => boolean;
  /** Whether a scan of a full-height square can be answered from the stream right now. */
  streaming: () => boolean;
  /**
   * Ask the host to keep scanning the full-height square centered here. What a
   * scan does while the stream is not answering yet, so that it starts.
   */
  watch: (center: FramePoint | undefined, confidenceThreshold: number) => void;
  /**
   * The host's next result for the full-height square centered here. Rejects
   * when none comes in time, after which `streaming` is false until one does.
   */
  latest: (
    center: FramePoint | undefined,
    confidenceThreshold: number,
  ) => Promise<RemoteVideoResult>;
  /** What the outgoing video stream is carrying; undefined while there is none. */
  video: () => Promise<VideoStats | undefined>;
  /** Where the link stands, for the status the driver sees. */
  status: () => RemoteLinkStatus;
  /** Everything known about the latest connection attempt, for the details screen. */
  details: () => RemoteLinkDetails;
  /** The route the open connection is using; undefined while there is none. */
  path: () => Promise<ConnectionPath | undefined>;
  /** Join the pairing's room; the returned function leaves it. */
  connect: () => () => void;
};
