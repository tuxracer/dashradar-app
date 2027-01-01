import { isBoolean, isNumber, isPlainObject, isString } from "remeda";
import type { DetectionCapture, SavedCapture } from "@/lib/detectionSaver";
import { isNormalizedBox } from "@/types";
import type { NormalizedBox } from "@/types";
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

/**
 * The Pascal VOC file each verdict would attach to a frame. Kept with a
 * detection that uploads unrated, which is what lets it be rated afterwards.
 */
export type RatingFiles = {
  readonly wrong: string;
  /** Absent for a frame with nothing detected, which has no boxes to send. */
  readonly correct?: string;
};

const isRatingFiles = (value: unknown): value is RatingFiles =>
  isPlainObject(value) &&
  isString(value.wrong) &&
  (value.correct === undefined || isString(value.correct));

/**
 * How a frame is labeled on Roboflow: by a verdict on what the detector found,
 * by boxes someone drew over it by hand, or not at all.
 */
export type Rating = Verdict | "unrated" | "drawn";

const RATINGS: readonly Rating[] = ["correct", "wrong", "unrated", "drawn"];

/**
 * Where a logged frame stands: it reached Roboflow, Roboflow refused it for
 * good and it was dropped, or it was saved by hand and is held on the device
 * until boxes are drawn on it. A held frame has not been sent anywhere.
 */
export type UploadOutcome = "uploaded" | "refused" | "held";

const UPLOAD_OUTCOMES: readonly UploadOutcome[] = [
  "uploaded",
  "refused",
  "held",
];

/** One finished upload, as the on-device log keeps it. */
export type UploadLogEntry = {
  /** The frame's file name, which is also its name on Roboflow. */
  name: string;
  /** When it finished, in milliseconds since the epoch. */
  at: number;
  outcome: UploadOutcome;
  rating: Rating;
  /** The "workspace/project" it was sent to. */
  project: string;
  /** Roboflow's id for the image. Absent when it was refused before landing. */
  imageId?: string;
  /** A small copy of the picture that was sent. Absent if it could not be made. */
  thumbnail?: Blob;
  /**
   * What the detector found, as fractions of the picture that was sent,
   * whatever the verdict on it. Absent for a frame saved by hand.
   */
  boxes?: readonly NormalizedBox[];
  /**
   * The boxes drawn on it by hand, as fractions of the picture that was sent.
   * Present exactly while the rating is "drawn".
   */
  drawn?: readonly NormalizedBox[];
  /** The detector's highest score in the frame. Absent with nothing detected. */
  confidence?: number;
  /** What each verdict would attach, for rating the frame from the log. */
  ratings?: RatingFiles;
  /**
   * Whether the picture that was sent is kept beside the log, which is what a
   * changed rating is uploaded again from.
   */
  original?: boolean;
};

/** The picture a logged frame was sent as, and the tags it carried. */
export type LoggedOriginal = {
  image: Blob;
  /** Without the verdict, which a changed rating replaces. */
  tags: readonly string[];
};

const isBoxes = (value: unknown): value is NormalizedBox[] =>
  Array.isArray(value) && value.every(isNormalizedBox);

const isAbsentOr = <T>(
  value: unknown,
  guard: (present: unknown) => present is T,
): value is T | undefined => value === undefined || guard(value);

export const isUploadLogEntry = (value: unknown): value is UploadLogEntry =>
  isPlainObject(value) &&
  isString(value.name) &&
  isNumber(value.at) &&
  isString(value.project) &&
  UPLOAD_OUTCOMES.some((outcome) => outcome === value.outcome) &&
  RATINGS.some((rating) => rating === value.rating) &&
  isAbsentOr(value.imageId, isString) &&
  isAbsentOr(value.confidence, isNumber) &&
  isAbsentOr(value.ratings, isRatingFiles) &&
  isAbsentOr(value.original, isBoolean) &&
  isAbsentOr(
    value.thumbnail,
    (present): present is Blob => present instanceof Blob,
  ) &&
  isAbsentOr(value.boxes, isBoxes) &&
  isAbsentOr(value.drawn, isBoxes);

/** A log entry as read back, with the key that orders it. */
export type LoggedUpload = UploadLogEntry & {
  /** Counts up with every entry, so it is unique and newer means larger. */
  seq: number;
};

/** A page of the log, with how many entries the whole log holds. */
export type UploadLogPage = {
  entries: LoggedUpload[];
  total: number;
};

/** The record of finished uploads, kept on the device across launches. */
export type UploadLog = {
  /** Adds an entry, with the picture that was sent kept beside it if given. */
  add: (entry: UploadLogEntry, original?: LoggedOriginal) => Promise<void>;
  /** Removes an entry and the picture kept with it. */
  remove: (seq: number) => Promise<void>;
  /**
   * Record a label given after the fact, with the boxes if they were drawn by
   * hand. An entry no longer held is left.
   */
  rate: (
    seq: number,
    rating: Exclude<Rating, "unrated">,
    drawn?: readonly NormalizedBox[],
  ) => Promise<void>;
  /**
   * The picture kept with an entry. Read one at a time, and never by `list`,
   * so the sheet of thumbnails stays cheap however large these are.
   */
  original: (seq: number) => Promise<LoggedOriginal | undefined>;
  /** The entry for an image Roboflow holds, if this device uploaded it. */
  find: (imageId: string) => Promise<LoggedUpload | undefined>;
  /**
   * The keys of every landed frame with a kept picture whose image is not
   * among the ids given, oldest first.
   */
  missing: (held: ReadonlySet<string>) => Promise<number[]>;
  /** Every entry whose file name starts with the given text. */
  named: (
    prefix: string,
  ) => Promise<Pick<LoggedUpload, "seq" | "project" | "imageId">[]>;
  get: (seq: number) => Promise<LoggedUpload | undefined>;
  /** Record that an entry's frame now sits in another project, under a new id. */
  relocate: (seq: number, project: string, imageId: string) => Promise<void>;
  /**
   * The newest entries, newest first, and no more than the limit: every entry
   * carries a picture, so reading the whole log would load all of them.
   */
  list: (limit: number) => Promise<UploadLogPage>;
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
  /**
   * What the detector found, as fractions of this image. Only the upload log
   * reads it; what Roboflow is told is the annotation.
   */
  boxes?: readonly NormalizedBox[];
  /** The boxes drawn on it by hand, for the log to carry. */
  drawn?: readonly NormalizedBox[];
  /** The detector's highest score in the frame, for the log to carry. */
  confidence?: number;
  /** What each verdict would attach, for the log to carry. */
  ratings?: RatingFiles;
  /**
   * Set on a frame sent again to replace a label that already counted toward
   * the collection, so fixing a drawing does not count the frame twice.
   */
  counted?: true;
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

/** A square of a frame, in that frame's pixels. */
export type CutoutRegion = { sx: number; sy: number; side: number };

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

/**
 * How a change of rating ended: attached in place, queued to upload again, or
 * the failure that stopped it.
 */
export type RateOutcome = "rated" | "requeued" | UploadFailure;

/** How far a copy of the log into the current project has got. */
export type CopyProgress = {
  /** Frames that landed. */
  copied: number;
  /** Frames Roboflow refused or whose kept picture could not be read. */
  skipped: number;
  /** Frames there were to send when it started. */
  of: number;
};

/**
 * How labeling a project image in place ended. `conflict` is Roboflow keeping
 * a label the image already had, which only a fresh upload can replace.
 */
export type ProjectLabelOutcome = "rated" | "conflict" | UploadFailure;

/**
 * One image as the project on Roboflow holds it, whoever put it there. Every
 * field but the id is whatever Roboflow chose to send, so each may be absent.
 */
export type ProjectImage = {
  id: string;
  name?: string;
  /** When Roboflow took it, in milliseconds since the epoch. */
  created?: number;
  /** Which of train, valid, or test it sits in. */
  split?: string;
  tags: readonly string[];
  /**
   * The classes boxed on it, each with how many boxes. Empty both for an image
   * marked as holding nothing and for one nobody has labeled: the listing
   * does not tell those apart.
   */
  labels: readonly { name: string; count: number }[];
  /** Read off its tags: how this app rated it, or unrated for any other. */
  rating: Rating;
  /** Where a small copy of the picture is served from, when it can be told. */
  thumbnail?: string;
  /** Where the full picture is served from, when it can be told. */
  original?: string;
};

/** The boxes annotated on a project image, in that picture's own pixels. */
export type ProjectAnnotation = {
  width: number;
  height: number;
  boxes: {
    label: string;
    xmin: number;
    ymin: number;
    xmax: number;
    ymax: number;
  }[];
};

/**
 * What Roboflow says of one image that the listing does not carry: where its
 * pictures are served from, and what is annotated on it.
 */
export type ProjectImageDetails = {
  original?: string;
  thumb?: string;
  annotation?: ProjectAnnotation;
};

/** A page of a project's images, or why it could not be read. */
export type ProjectPage =
  | {
      images: ProjectImage[];
      /** How many the project holds, when Roboflow says. */
      total?: number;
    }
  | { failure: UploadFailure };

/** What the uploader publishes for the UI. Replaced wholesale on change. */
export type UploadSnapshot = {
  /** Frames waiting for an answer to the question on the glass. */
  awaitingVerdict: number;
  /**
   * The frame the question is about: the oldest hand-saved one waiting, or
   * else the newest detection. Present exactly while awaitingVerdict is above
   * zero.
   */
  offered?: DetectionCapture;
  /**
   * When the question closes as a thumbs down unless it is answered, in
   * milliseconds since the epoch. Present alongside `offered`.
   */
  offerEndsAt?: number;
  /** Frames stored on the device that have not reached Roboflow. */
  queued: number;
  /** Frames that reached Roboflow since launch. */
  uploaded: number;
  /** The same frames by how they were labeled. Replaced when one lands. */
  landed: Readonly<Record<Rating, number>>;
  /**
   * Frames Roboflow took since launch labeled as holding a vehicle, rated
   * right or drawn on by hand. A drawing's close-ups are not counted.
   */
  collected: number;
  /** Why the queue last stopped, cleared by the next frame that lands. */
  failure?: UploadFailure;
};

export type RoboflowUploader = {
  getSnapshot: () => UploadSnapshot;
  /** Register for snapshot changes; returns the unsubscribe. */
  subscribe: (onChange: () => void) => () => void;
  /**
   * Point uploads at a project, or switch them off with undefined. Switching
   * off drops whatever was waiting for a verdict and sends nothing more.
   */
  setTarget: (target: RoboflowTarget | undefined) => void;
  /**
   * Take a saved frame. False while uploads are off, which leaves the frame to
   * be downloaded instead.
   */
  accept: (saved: SavedCapture) => boolean;
  /**
   * Whether a frame saved by hand is asked about. Off, which is how it
   * starts, those go straight to the log, held. A detection is asked about
   * either way.
   */
  setAsking: (asking: boolean) => void;
  /**
   * Answer the question on the glass: every waiting detection at once, or the
   * one hand-saved frame it is showing, with the next asked about after it.
   */
  resolve: (verdict: Verdict) => void;
  /** Throw away what the question covers: none of it is sent or kept. */
  discard: () => void;
  /** Try the queue now, for when the connection is known to be back. */
  flush: () => void;
  /**
   * Change how a logged frame is rated. An unrated frame takes a verdict in
   * place. A rated one cannot: Roboflow keeps the annotation it has, so the
   * frame is deleted there and queued to upload again from the kept picture
   * under the new rating. Resolves to which of those happened, or why not.
   */
  rate: (
    entry: Pick<
      LoggedUpload,
      | "seq"
      | "name"
      | "project"
      | "imageId"
      | "ratings"
      | "rating"
      | "boxes"
      | "confidence"
    >,
    rating: Exclude<Rating, "drawn">,
  ) => Promise<RateOutcome>;
  /**
   * Label a logged frame with boxes drawn over it by hand, as fractions of
   * the picture that was sent, replacing whatever it was labeled with. Lands
   * the way a changed rating does, and needs the kept picture either way,
   * since the annotation is written in that picture's pixels. A held frame
   * is sent for the first time, with the boxes on it.
   */
  annotate: (
    entry: Pick<
      LoggedUpload,
      | "outcome"
      | "seq"
      | "name"
      | "project"
      | "imageId"
      | "ratings"
      | "rating"
      | "boxes"
      | "confidence"
    >,
    boxes: readonly NormalizedBox[],
  ) => Promise<RateOutcome>;
  /**
   * Send a picture that did not come from the camera, with boxes drawn over
   * it as fractions of the whole picture. It goes up as the square a scan
   * would read of it, the way a camera frame does, with a close-up of each
   * box. With no boxes it is sent as a picture that holds nothing to find,
   * which is a training example too. Sent at once to the project given and not through the queue, so it
   * works while camera uploads are switched off, and a failure is the
   * caller's to show and try again.
   */
  addPicture: (
    destination: RoboflowTarget,
    image: Blob,
    boxes: readonly NormalizedBox[],
  ) => Promise<RateOutcome>;
  /**
   * Delete a logged frame from its Roboflow project, then from the log.
   * Resolves to why it failed, or undefined once Roboflow has let it go. A
   * held frame, which Roboflow never had, only leaves the log.
   */
  remove: (
    entry: Pick<LoggedUpload, "outcome" | "seq" | "project" | "imageId">,
  ) => Promise<UploadFailure | undefined>;
  /**
   * A page of every image in the project, from Roboflow, not from this
   * device's log: `offset` images in, `limit` at most.
   */
  readProject: (offset: number, limit: number) => Promise<ProjectPage>;
  /**
   * How many logged frames the current project does not hold, which `copyLog`
   * would send. Asks Roboflow for the project's images, and judges by image
   * id, not by the project's name: a project deleted and made again under the
   * same name holds none of them. Zero if Roboflow could not be asked.
   */
  countMissing: () => Promise<number>;
  /**
   * Send every logged frame the current project does not hold, from the
   * picture kept with it and under the rating it carries, moving each log
   * entry over as its frame lands. One at a time, and safe to run again: a
   * frame that landed is no longer missing. Resolves once it has
   * been through them all, or with the failure that stopped it.
   */
  copyLog: (
    onProgress?: (progress: CopyProgress) => void,
  ) => Promise<CopyProgress & { failure?: UploadFailure }>;
  /** This device's log entry for a project image, if it uploaded that image. */
  findLogged: (imageId: string) => Promise<LoggedUpload | undefined>;
  /**
   * Label a project image this device holds no copy of, in place: as holding
   * nothing with no boxes, or with boxes drawn by hand as fractions of a
   * picture of the given size in pixels. It cannot replace a label the image
   * already has, since that takes uploading the picture again.
   */
  labelProjectImage: (
    image: Pick<ProjectImage, "id" | "name">,
    size: { width: number; height: number },
    boxes: readonly NormalizedBox[],
  ) => Promise<ProjectLabelOutcome>;
  /**
   * Delete an image from the project. Resolves to why it failed, or undefined
   * once Roboflow has let it go.
   */
  removeProjectImage: (id: string) => Promise<UploadFailure | undefined>;
  /**
   * Delete several images from the project, and each one's entry in this
   * device's log. Resolves to the ids Roboflow let go, with why it stopped if
   * it did not get through them all.
   */
  removeProjectImages: (
    ids: readonly string[],
  ) => Promise<{ removed: string[]; failure?: UploadFailure }>;
  /**
   * The addresses Roboflow gives for one image's pictures, which the listing
   * does not carry. Undefined if it could not be asked or did not say.
   */
  readProjectImage: (id: string) => Promise<ProjectImageDetails | undefined>;
  /**
   * The full picture kept with a logged frame, for looking at one closely.
   * Undefined if none was kept or it cannot be read.
   */
  readOriginal: (seq: number) => Promise<Blob | undefined>;
  /** The newest finished uploads on record. Empty if the log is unreadable. */
  readLog: (limit: number) => Promise<UploadLogPage>;
};

export type RoboflowUploaderOptions = {
  store: SampleStore;
  log: UploadLog;
  /** Test seam: defaults to the browser's fetch. */
  fetchFn?: typeof fetch;
  /** Test seam: defaults to cropping on a canvas. */
  crop?: (
    image: Blob,
    center?: FramePoint,
    side?: number,
  ) => Promise<SquareCrop>;
  /** Test seam: defaults to shrinking on a canvas. */
  thumbnail?: (image: Blob) => Promise<Blob>;
  /** Test seam: defaults to decoding the picture for its size in pixels. */
  measure?: (image: Blob) => Promise<{ width: number; height: number }>;
};
