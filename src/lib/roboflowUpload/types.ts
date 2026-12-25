import { isNumber, isPlainObject, isString } from "remeda";
import type { SavedCapture } from "@/lib/detectionSaver";
import type { FramePoint } from "@/workers/detection/inference";

/** Where uploads go and what signs them. */
export type RoboflowTarget = {
  workspace: string;
  project: string;
  apiKey: string;
};

/**
 * What the driver said about a detection: it was a patrol vehicle, or it was
 * not.
 */
export type Verdict = "correct" | "wrong";

/** How a frame was labeled when it uploaded: by a verdict, or not at all. */
export type Rating = Verdict | "unrated";

const RATINGS: readonly Rating[] = ["correct", "wrong", "unrated"];

/**
 * How a queued frame ended: it reached Roboflow, or Roboflow refused it for
 * good and it was dropped.
 */
export type UploadOutcome = "uploaded" | "refused";

const UPLOAD_OUTCOMES: readonly UploadOutcome[] = ["uploaded", "refused"];

/** One finished upload, as the on-device log keeps it. No image is kept. */
export type UploadLogEntry = {
  /** The frame's file name, which is also its name on Roboflow. */
  name: string;
  /** When it finished, in milliseconds since the epoch. */
  at: number;
  outcome: UploadOutcome;
  rating: Rating;
  /** The "workspace/project" it was sent to. */
  project: string;
};

export const isUploadLogEntry = (value: unknown): value is UploadLogEntry =>
  isPlainObject(value) &&
  isString(value.name) &&
  isNumber(value.at) &&
  isString(value.project) &&
  UPLOAD_OUTCOMES.some((outcome) => outcome === value.outcome) &&
  RATINGS.some((rating) => rating === value.rating);

/** The record of finished uploads, kept on the device across launches. */
export type UploadLog = {
  add: (entry: UploadLogEntry) => Promise<void>;
  /** Every entry kept, newest first. */
  list: () => Promise<UploadLogEntry[]>;
};

/** One frame waiting to reach Roboflow, as the queue stores it. */
export type QueuedSample = {
  /** The file name, which is unique per capture. */
  id: string;
  image: Blob;
  tags: readonly string[];
  /**
   * A Pascal VOC file to attach once the image is up. Absent for a frame that
   * uploads unlabeled.
   */
  annotation?: string;
  /**
   * Roboflow's id for the image, kept once the upload lands so a retry of the
   * annotation does not send the picture again.
   */
  imageId?: string;
};

/**
 * The square of a frame the detector scanned, cut out as its own JPEG, with
 * where it sat in the frame it came from, in that frame's pixels.
 */
export type SquareCrop = {
  image: Blob;
  frame: { width: number; height: number };
  region: { sx: number; sy: number; side: number };
};

/** Where waiting frames are kept between attempts and across launches. */
export type SampleStore = {
  put: (sample: QueuedSample) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /**
   * The oldest waiting frame. One at a time on purpose: reading the whole
   * queue would decode every stored JPEG into memory at once.
   */
  first: () => Promise<QueuedSample | undefined>;
  count: () => Promise<number>;
};

/**
 * Why an upload did not land. "offline" and "busy" may clear by themselves,
 * "unauthorized" and "not-found" need the settings fixed, and "rejected" is a
 * frame Roboflow will never take.
 */
export type UploadFailure =
  | "offline"
  | "busy"
  | "unauthorized"
  | "not-found"
  | "rejected";

const UPLOAD_FAILURES: readonly UploadFailure[] = [
  "offline",
  "busy",
  "unauthorized",
  "not-found",
  "rejected",
];

/** A failed Roboflow request, carrying why so the queue can decide what next. */
export class UploadError extends Error {
  readonly code: UploadFailure;
  constructor(code: UploadFailure) {
    super(`Roboflow upload failed: ${code}`);
    this.name = "UploadError";
    this.code = code;
  }
}

export const isUploadError = (value: unknown): value is UploadError =>
  value instanceof UploadError && UPLOAD_FAILURES.includes(value.code);

/** What the uploader publishes for the UI. Replaced wholesale on change. */
export type UploadSnapshot = {
  /** Detections on the glass waiting for a thumbs up or down. */
  awaitingVerdict: number;
  /** Frames stored on the device that have not reached Roboflow. */
  queued: number;
  /** Frames that reached Roboflow since launch. */
  uploaded: number;
  /** The same frames by how they were labeled. Replaced when one lands. */
  landed: Readonly<Record<Rating, number>>;
  /** Why the queue last stopped, cleared by the next frame that lands. */
  failure?: UploadFailure;
};

export type RoboflowUploader = {
  getSnapshot: () => UploadSnapshot;
  /** Register for snapshot changes; returns the unsubscribe. */
  subscribe: (onChange: () => void) => () => void;
  /**
   * Point uploads at a project, or switch them off with undefined. Switching
   * off queues whatever was waiting for a verdict and sends nothing more.
   */
  setTarget: (target: RoboflowTarget | undefined) => void;
  /**
   * Take a saved frame. False while uploads are off, which leaves the frame to
   * be downloaded instead.
   */
  accept: (saved: SavedCapture) => boolean;
  /** Label every detection waiting for a verdict and queue it. */
  resolve: (verdict: Verdict) => void;
  /** Try the queue now, for when the connection is known to be back. */
  flush: () => void;
  /** Every finished upload on record, newest first. Empty if unreadable. */
  readLog: () => Promise<UploadLogEntry[]>;
};

export type RoboflowUploaderOptions = {
  store: SampleStore;
  log: UploadLog;
  /** Test seam: defaults to the browser's fetch. */
  fetchFn?: typeof fetch;
  /** Test seam: defaults to cropping on a canvas. */
  crop?: (
    image: Blob,
    zoom: number,
    center?: FramePoint,
  ) => Promise<SquareCrop>;
};
