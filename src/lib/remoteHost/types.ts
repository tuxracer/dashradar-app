import type {
  ConnectionPath,
  RemoteScanStages,
  VideoStats,
} from "@/lib/remoteLink";
import type { DetectionErrorCode } from "@/workers/detection/types";

/** idle: no phone has asked for a model yet. */
export type RemoteHostModelStatus = "idle" | "loading" | "ready" | "error";

/** What a host shows about itself, replaced wholesale on change. */
export type RemoteHostSnapshot = {
  /** Peers in the room, which is one while a phone is connected. */
  peers: number;
  model: RemoteHostModelStatus;
  /** The model the phone asked for, as reported anywhere a model is named. */
  modelName: string | undefined;
  /** Download progress from 0 to 1, while the weights are streaming. */
  progress: number | undefined;
  error: DetectionErrorCode | undefined;
  /** The last thing the room reported going wrong, such as a failed connection. */
  linkError: string | undefined;
  /** Frames answered since the page loaded. */
  scans: number;
  /** The model's time on the last frame, in milliseconds. */
  inferenceMs: number;
  /** Where the time went on the last frame the phone finished, as it reported. */
  stages: RemoteScanStages | undefined;
  /**
   * The network's share of recent frames, since one frame's swings too far to
   * judge a change by. Undefined until a frame has reported it.
   */
  network:
    | { median: number; least: number; most: number; frames: number }
    | undefined;
  /**
   * The element playing the phone's video stream while it sends one, for the
   * page to show. Scans are cut from what this element is displaying.
   */
  videoElement: HTMLVideoElement | undefined;
  /** The stream that element is playing, for the page to record. */
  videoStream: MediaStream | undefined;
  /** What that stream is carrying, and how many scans a second it is getting. */
  video: (VideoStats & { scansPerSecond: number }) | undefined;
  /** The route the connection to the phone is using. */
  path: ConnectionPath | undefined;
};

/** The computer's side of a pairing, inert until started. */
export type RemoteHost = {
  getSnapshot: () => RemoteHostSnapshot;
  subscribe: (onChange: () => void) => () => void;
  /** Join the room and serve frames; the returned function stops both. */
  start: () => () => void;
  /** Whether this page is saving the phone's video, which the phone is told. */
  setRecording: (recording: boolean) => void;
};
