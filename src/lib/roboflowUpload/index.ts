import {
  chunk,
  clamp,
  firstBy,
  isNumber,
  isPlainObject,
  isString,
  sortBy,
} from "remeda";
import { escapeXml, SAVED_FILE_PREFIX } from "@/lib/detectionSaver";
import { lookFor } from "@/lib/scanPlanner";
import type { SavedCapture } from "@/lib/detectionSaver";
import type { Detection, NormalizedBox } from "@/types";
import { SAVED_FRAME_JPEG_QUALITY } from "@/workers/detection/consts";
import { centerCropRegion } from "@/workers/detection/inference";
import type { FramePoint } from "@/workers/detection/inference";
import {
  DRAWN_BOX_CLASS,
  OFFER_CUTOUT_MIN_SIDE_PX,
  OFFER_CUTOUT_SCALE,
  PROJECT_DELETE_BATCH,
  PROJECT_IMAGE_FIELDS,
  PROJECT_PAGE_SIZE,
  ROBOFLOW_API_ORIGIN,
  ROBOFLOW_BATCH_NAME,
  ROBOFLOW_IMPORT_TAG,
  ROBOFLOW_SOURCE_ORIGIN,
  ROBOFLOW_SOURCE_TAG,
  UPLOAD_LOG_DB_NAME,
  UPLOAD_LOG_MAX,
  UPLOAD_LOG_STORE_NAME,
  UPLOAD_LOG_THUMBNAIL_QUALITY,
  UPLOAD_LOG_THUMBNAIL_SIDE,
  UPLOAD_ORIGINALS_DB_NAME,
  UPLOAD_ORIGINALS_STORE_NAME,
  UPLOAD_QUEUE_DB_NAME,
  UPLOAD_QUEUE_MAX,
  UPLOAD_QUEUE_STORE_NAME,
  UPLOAD_RETRY_DELAY_MS,
  VERDICT_OFFER_MS,
  LOOK_BOX_MIN_VISIBLE,
  ROBOFLOW_LOOK_TAG,
  VERDICT_PENDING_MAX,
} from "./consts";
import type {
  CutoutRegion,
  LoggedOriginal,
  LoggedUpload,
  ProjectAnnotation,
  ProjectImage,
  ProjectImageDetails,
  ProjectPage,
  QueuedSample,
  RateOutcome,
  Rating,
  RoboflowTarget,
  RoboflowUploader,
  RoboflowUploaderOptions,
  SampleStore,
  SquareCrop,
  UploadFailure,
  UploadLog,
  UploadLogEntry,
  UploadOutcome,
  UploadSnapshot,
  Verdict,
} from "./types";
import { isUploadError, isUploadLogEntry, UploadError } from "./types";

export * from "./consts";
export * from "./types";

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-_]*$/i;

/**
 * Reads a project out of what someone typed or pasted: "workspace/project", or
 * the address of the project's page on Roboflow. Undefined until both parts
 * are there.
 */
export const parseRoboflowProject = (
  text: string,
): Pick<RoboflowTarget, "workspace" | "project"> | undefined => {
  const path = text.trim().replace(/^https?:\/\/[^/]+\//i, "");
  const [workspace, project] = path.split(/[/?#]/);
  return workspace &&
    project &&
    SLUG_PATTERN.test(workspace) &&
    SLUG_PATTERN.test(project)
    ? { workspace, project }
    : undefined;
};

/** The upload target the settings describe, or undefined while incomplete. */
export const resolveRoboflowTarget = ({
  enabled,
  project,
  apiKey,
}: {
  enabled: boolean;
  project: string;
  apiKey: string;
}): RoboflowTarget | undefined => {
  const parsed = parseRoboflowProject(project);
  const key = apiKey.trim();
  return enabled && parsed && key ? { ...parsed, apiKey: key } : undefined;
};

/**
 * Moves boxes from fractions of the whole frame to pixels of the square cut
 * from it, each clipped to the square.
 */
const boxesInSquare = (
  { frame, region }: Pick<SquareCrop, "frame" | "region">,
  detections: readonly Detection[],
) => {
  const along = (fraction: number, extent: number, origin: number) =>
    clamp(fraction * extent - origin, { min: 0, max: region.side });
  return detections.map(({ label, rawLabel, box }) => ({
    name: rawLabel ?? label,
    xmin: along(box.xmin, frame.width, region.sx),
    xmax: along(box.xmax, frame.width, region.sx),
    ymin: along(box.ymin, frame.height, region.sy),
    ymax: along(box.ymax, frame.height, region.sy),
  }));
};

/**
 * The same boxes as fractions of the square, for drawing over a copy of it at
 * any size. One left with no area is dropped.
 */
const fractionalBoxes = (
  square: Pick<SquareCrop, "frame" | "region">,
  detections: readonly Detection[],
): NormalizedBox[] =>
  boxesInSquare(square, detections)
    .filter((box) => box.xmax > box.xmin && box.ymax > box.ymin)
    .map(({ xmin, xmax, ymin, ymax }) => ({
      xmin: xmin / square.region.side,
      xmax: xmax / square.region.side,
      ymin: ymin / square.region.side,
      ymax: ymax / square.region.side,
    }));

type PixelBox = {
  name: string;
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
};

/**
 * A Pascal VOC file for a picture, its boxes rounded to whole pixels. One left
 * with no area is dropped, and with none left the file names no objects, which
 * is how Roboflow is told the image holds nothing to find.
 */
const vocFile = (
  name: string,
  { width, height }: { width: number; height: number },
  boxes: readonly PixelBox[],
): string => {
  const objects = boxes
    .map((box) => {
      const xmin = Math.round(box.xmin);
      const xmax = Math.round(box.xmax);
      const ymin = Math.round(box.ymin);
      const ymax = Math.round(box.ymax);
      return xmax > xmin && ymax > ymin
        ? [
            `<object><name>${escapeXml(box.name)}</name>`,
            `<bndbox><xmin>${xmin}</xmin><ymin>${ymin}</ymin>`,
            `<xmax>${xmax}</xmax><ymax>${ymax}</ymax></bndbox></object>`,
          ].join("")
        : "";
    })
    .join("");
  return [
    `<annotation><filename>${escapeXml(name)}</filename>`,
    `<size><width>${width}</width><height>${height}</height><depth>3</depth></size>`,
    objects,
    `</annotation>`,
  ].join("");
};

/**
 * A Pascal VOC file for the square cut from a frame. Boxes arrive as fractions
 * of the whole frame, so each is moved into the square and clipped to it.
 * Boxes carry the checkpoint's own class name, since that is the dataset's.
 */
export const buildVocAnnotation = (
  name: string,
  square: Pick<SquareCrop, "frame" | "region">,
  detections: readonly Detection[],
): string => {
  const side = Math.round(square.region.side);
  return vocFile(
    name,
    { width: side, height: side },
    boxesInSquare(square, detections),
  );
};

/**
 * A Pascal VOC file for boxes drawn by hand over the picture that was sent,
 * given as fractions of it and each clipped to it.
 */
const buildDrawnAnnotation = (
  name: string,
  size: { width: number; height: number },
  boxes: readonly NormalizedBox[],
): string => {
  const along = (fraction: number, extent: number) =>
    clamp(fraction * extent, { min: 0, max: extent });
  return vocFile(
    name,
    size,
    boxes.map((box) => ({
      name: DRAWN_BOX_CLASS,
      xmin: along(box.xmin, size.width),
      xmax: along(box.xmax, size.width),
      ymin: along(box.ymin, size.height),
      ymax: along(box.ymax, size.height),
    })),
  );
};

/**
 * The boxes a square of a picture shows, as fractions of the square and
 * clipped to it. One with too little of itself inside is left out.
 */
const boxesWithin = (
  boxes: readonly NormalizedBox[],
  size: { width: number; height: number },
  region: { sx: number; sy: number; side: number },
): NormalizedBox[] => {
  const across = (fraction: number, extent: number, origin: number) =>
    clamp((fraction * extent - origin) / region.side, { min: 0, max: 1 });
  return boxes.flatMap((each) => {
    const cut = {
      xmin: across(each.xmin, size.width, region.sx),
      xmax: across(each.xmax, size.width, region.sx),
      ymin: across(each.ymin, size.height, region.sy),
      ymax: across(each.ymax, size.height, region.sy),
    };
    const whole =
      (each.xmax - each.xmin) *
      size.width *
      ((each.ymax - each.ymin) * size.height);
    const visible =
      (cut.xmax - cut.xmin) * (cut.ymax - cut.ymin) * region.side ** 2;
    return whole > 0 && visible / whole >= LOOK_BOX_MIN_VISIBLE ? [cut] : [];
  });
};

/** A close-up of a hand-labeled picture, and the boxes that fall in it. */
export type DrawnLook = {
  center: FramePoint;
  /** Edge of the square, in the picture's pixels. */
  side: number;
  /** The drawn boxes it shows, as fractions of the square. */
  boxes: NormalizedBox[];
};

/**
 * The close-ups a second look would have taken of boxes drawn by hand: one
 * square of the picture's own pixels around each box, sized by the planner's
 * own rule so the training picture matches what a look hands the model. A box
 * an earlier close-up already holds whole gets none of its own, and a box too
 * large for a look to enlarge gets none either.
 */
export const drawnLooks = (
  boxes: readonly NormalizedBox[],
  size: { width: number; height: number },
): DrawnLook[] => {
  const looks: (DrawnLook & { sx: number; sy: number })[] = [];
  for (const box of boxes) {
    const within = ({
      sx,
      sy,
      side,
    }: {
      sx: number;
      sy: number;
      side: number;
    }) =>
      box.xmin * size.width >= sx &&
      box.xmax * size.width <= sx + side &&
      box.ymin * size.height >= sy &&
      box.ymax * size.height <= sy + side;
    const look = looks.some(within) ? undefined : lookFor(box, size);
    if (!look) {
      continue;
    }
    const region = centerCropRegion(
      size.width,
      size.height,
      look.center,
      look.side,
    );
    looks.push({
      ...look,
      ...region,
      boxes: boxesWithin(boxes, size, region),
    });
  }
  return looks.map(({ center, side, boxes: shown }) => ({
    center,
    side,
    boxes: shown,
  }));
};

/**
 * The squares a picture that did not come from the camera is sent as. Each is
 * the picture's whole short edge, which is what a scan reads of a camera
 * frame, slid along the long edge to hold the boxes drawn on it. Boxes too far
 * apart for one square get one each, and a square showing too little of any
 * box is left out, since it would upload as holding nothing.
 */
export const importSquares = (
  boxes: readonly NormalizedBox[],
  size: { width: number; height: number },
): DrawnLook[] => {
  const short = Math.min(size.width, size.height);
  const wide = size.width >= size.height;
  const long = wide ? size.width : size.height;
  const spans = sortBy(
    boxes.map((box) =>
      wide
        ? { low: box.xmin * long, high: box.xmax * long }
        : { low: box.ymin * long, high: box.ymax * long },
    ),
    ({ low }) => low,
  );
  const groups: { low: number; high: number }[] = [];
  for (const { low, high } of spans) {
    const last = groups.at(-1);
    if (last && Math.max(last.high, high) - last.low <= short) {
      last.high = Math.max(last.high, high);
    } else {
      groups.push({ low, high });
    }
  }
  return groups.flatMap(({ low, high }) => {
    const along = (low + high) / 2 / long;
    const center = wide ? { x: along, y: 0.5 } : { x: 0.5, y: along };
    const region = centerCropRegion(size.width, size.height, center, short);
    const shown = boxesWithin(boxes, size, region);
    return shown.length > 0 ? [{ center, side: short, boxes: shown }] : [];
  });
};

const pad = (value: number, length = 2) => String(value).padStart(length, "0");

/** An imported picture's file name without its extension, from local time. */
const importStem = (at: Date): string =>
  `${SAVED_FILE_PREFIX}-${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}` +
  `-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}` +
  `-${pad(at.getMilliseconds(), 3)}-${ROBOFLOW_IMPORT_TAG}`;

const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR = 500;

const failureForStatus = (status: number): UploadFailure => {
  if (status === HTTP_UNAUTHORIZED || status === HTTP_FORBIDDEN) {
    return "unauthorized";
  }
  if (status === HTTP_NOT_FOUND) {
    return "not-found";
  }
  return status === HTTP_TOO_MANY_REQUESTS || status >= HTTP_SERVER_ERROR
    ? "busy"
    : "rejected";
};

/**
 * One request to Roboflow. The key travels as a header, never in the address,
 * so it cannot end up in a crash report's record of requests made.
 */
const request = async (
  fetchFn: typeof fetch,
  target: RoboflowTarget,
  url: URL,
  init: RequestInit,
): Promise<Response> => {
  try {
    return await fetchFn(url, {
      method: "POST",
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${target.apiKey}` },
    });
  } catch {
    throw new UploadError("offline");
  }
};

/** Adds the picture to the project and returns Roboflow's id for it. */
const uploadImage = async (
  fetchFn: typeof fetch,
  target: RoboflowTarget,
  sample: QueuedSample,
): Promise<string> => {
  const url = new URL(
    `/${target.workspace}/${target.project}/upload`,
    ROBOFLOW_API_ORIGIN,
  );
  url.searchParams.set("batch", ROBOFLOW_BATCH_NAME);
  for (const tag of sample.tags) {
    url.searchParams.append("tag", tag);
  }
  const body = new FormData();
  body.append("name", sample.id);
  body.append("split", "train");
  body.append("file", sample.image, sample.id);
  const response = await request(fetchFn, target, url, { body });
  if (!response.ok) {
    throw new UploadError(failureForStatus(response.status));
  }
  // A picture the project already holds comes back with its existing id, which
  // is what makes sending one twice harmless.
  const result: unknown = await response.json().catch(() => undefined);
  if (!isPlainObject(result) || !isString(result.id)) {
    throw new UploadError("rejected");
  }
  return result.id;
};

/**
 * Attaches the VOC file, which also moves the image into the dataset. Roboflow
 * answers a second attempt with a conflict, so that counts as done, and the
 * returned flag says it happened for a caller that cannot assume the label
 * Roboflow kept is its own.
 */
const uploadAnnotation = async (
  fetchFn: typeof fetch,
  target: RoboflowTarget,
  imageId: string,
  sample: Pick<QueuedSample, "id" | "annotation">,
): Promise<{ conflict: boolean }> => {
  const url = new URL(
    `/${target.workspace}/${target.project}/annotate/${imageId}`,
    ROBOFLOW_API_ORIGIN,
  );
  url.searchParams.set("name", sample.id.replace(/\.jpg$/, ".xml"));
  const response = await request(fetchFn, target, url, {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ annotationFile: sample.annotation, labelmap: null }),
  });
  if (!response.ok && response.status !== HTTP_CONFLICT) {
    throw new UploadError(failureForStatus(response.status));
  }
  return { conflict: !response.ok };
};

/** Removes images, and whatever is annotated on them, from the project. */
const deleteImages = async (
  fetchFn: typeof fetch,
  target: RoboflowTarget,
  imageIds: readonly string[],
): Promise<void> => {
  const url = new URL(
    `/${target.workspace}/${target.project}/images`,
    ROBOFLOW_API_ORIGIN,
  );
  const response = await request(fetchFn, target, url, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ images: imageIds }),
  });
  if (!response.ok) {
    throw new UploadError(failureForStatus(response.status));
  }
};

const deleteImage = (
  fetchFn: typeof fetch,
  target: RoboflowTarget,
  imageId: string,
): Promise<void> => deleteImages(fetchFn, target, [imageId]);

const stringsIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter(isString) : [];

/** The classes a listing entry's `annotations` counts boxes under. */
const classesIn = (annotations: unknown): ProjectImage["labels"] =>
  isPlainObject(annotations) && isPlainObject(annotations.classes)
    ? Object.entries(annotations.classes).flatMap(([name, count]) =>
        isNumber(count) ? [{ name, count }] : [],
      )
    : [];

/**
 * One entry of a project listing, or undefined for one without an id. Read
 * field by field and leniently: the listing is Roboflow's to shape, and a
 * field it drops or renames should cost that field, not the whole page.
 */
export const parseProjectImage = (value: unknown): ProjectImage | undefined => {
  if (!isPlainObject(value) || !isString(value.id)) {
    return undefined;
  }
  const tags = stringsIn(value.tags);
  const { id, owner } = value;
  const pictureAt = (file: string) =>
    isString(owner)
      ? new URL(
          `/${encodeURIComponent(owner)}/${encodeURIComponent(id)}/${file}`,
          ROBOFLOW_SOURCE_ORIGIN,
        ).href
      : undefined;
  return {
    id: value.id,
    name: isString(value.name) ? value.name : undefined,
    created: isNumber(value.created) ? value.created : undefined,
    split: isString(value.split) ? value.split : undefined,
    tags,
    labels: classesIn(value.annotations),
    rating: LABEL_TAGS.find((label) => tags.includes(label)) ?? "unrated",
    thumbnail: pictureAt("thumb.jpg"),
    original: pictureAt("original.jpg"),
  };
};

/** Reads one page of the project's images. */
const listProjectImages = async (
  fetchFn: typeof fetch,
  target: RoboflowTarget,
  offset: number,
  limit: number,
): Promise<ProjectPage> => {
  const url = new URL(
    `/${target.workspace}/${target.project}/search`,
    ROBOFLOW_API_ORIGIN,
  );
  const response = await request(fetchFn, target, url, {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ offset, limit, fields: PROJECT_IMAGE_FIELDS }),
  });
  if (!response.ok) {
    throw new UploadError(failureForStatus(response.status));
  }
  const result: unknown = await response.json().catch(() => undefined);
  if (!isPlainObject(result) || !Array.isArray(result.results)) {
    throw new UploadError("rejected");
  }
  return {
    images: result.results.flatMap((entry) => parseProjectImage(entry) ?? []),
    total: isNumber(result.total) ? result.total : undefined,
  };
};

/** A number Roboflow may have sent as one or as its decimal string. */
const numberIn = (value: unknown): number | undefined => {
  const parsed = isString(value) ? Number.parseFloat(value) : value;
  return isNumber(parsed) && Number.isFinite(parsed) ? parsed : undefined;
};

/**
 * An image's annotation as Roboflow stores it: the picture's size, and each
 * shape with the center and size of its bounding box, polygons included.
 * Undefined unless the size is there, since the boxes mean nothing without it.
 */
export const parseAnnotation = (
  value: unknown,
): ProjectAnnotation | undefined => {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const width = numberIn(value.width);
  const height = numberIn(value.height);
  if (width === undefined || height === undefined) {
    return undefined;
  }
  const shapes: unknown[] = Array.isArray(value.boxes) ? value.boxes : [];
  return {
    width,
    height,
    boxes: shapes.flatMap((shape) => {
      if (!isPlainObject(shape)) {
        return [];
      }
      const x = numberIn(shape.x);
      const y = numberIn(shape.y);
      const wide = numberIn(shape.width);
      const tall = numberIn(shape.height);
      return x === undefined ||
        y === undefined ||
        wide === undefined ||
        tall === undefined
        ? []
        : [
            {
              label: isString(shape.label) ? shape.label : "",
              xmin: x - wide / 2,
              ymin: y - tall / 2,
              xmax: x + wide / 2,
              ymax: y + tall / 2,
            },
          ];
    }),
  };
};

/** The id of every image a project holds, read a page at a time. */
const projectImageIds = async (
  fetchFn: typeof fetch,
  target: RoboflowTarget,
): Promise<Set<string>> => {
  const held = new Set<string>();
  for (let offset = 0; ; ) {
    const page = await listProjectImages(
      fetchFn,
      target,
      offset,
      PROJECT_PAGE_SIZE,
    );
    if ("failure" in page) {
      throw new UploadError(page.failure);
    }
    for (const { id } of page.images) {
      held.add(id);
    }
    offset += page.images.length;
    if (
      page.images.length < PROJECT_PAGE_SIZE ||
      (page.total !== undefined && offset >= page.total)
    ) {
      return held;
    }
  }
};

/** Asks Roboflow where one image's pictures are and what is annotated on it. */
const readImageUrls = async (
  fetchFn: typeof fetch,
  target: RoboflowTarget,
  id: string,
): Promise<ProjectImageDetails | undefined> => {
  const url = new URL(
    `/${target.workspace}/${target.project}/images/${encodeURIComponent(id)}`,
    ROBOFLOW_API_ORIGIN,
  );
  const response = await request(fetchFn, target, url, { method: "GET" });
  const result: unknown = response.ok
    ? await response.json().catch(() => undefined)
    : undefined;
  const image =
    isPlainObject(result) && isPlainObject(result.image)
      ? result.image
      : undefined;
  const urls = isPlainObject(image?.urls) ? image.urls : undefined;
  const annotation = parseAnnotation(image?.annotation);
  return urls || annotation
    ? {
        original: isString(urls?.original) ? urls.original : undefined,
        thumb: isString(urls?.thumb) ? urls.thumb : undefined,
        annotation,
      }
    : undefined;
};

/**
 * How a queued frame was labeled, read off the label tag it carries. A frame
 * whose annotation could not be built still counts by its verdict, since the
 * tag reaches Roboflow either way.
 */
const LABEL_TAGS: readonly Rating[] = ["correct", "wrong", "drawn"];

const ratingOf = ({ tags }: QueuedSample): Rating =>
  LABEL_TAGS.find((label) => tags.includes(label)) ?? "unrated";

/**
 * How many frames a landing adds to the collection count: one for a frame
 * labeled as holding a vehicle, by a thumbs up or by boxes drawn on it. The
 * close-ups cut from a drawing are left out, so one drawing counts once.
 */
const collectedBy = (sample: QueuedSample): number => {
  const rating = ratingOf(sample);
  const holds =
    rating === "correct" ||
    (rating === "drawn" && !sample.tags.includes(ROBOFLOW_LOOK_TAG));
  return holds && !sample.counted ? 1 : 0;
};

/**
 * Cuts out the square the detector scanned, at the frame's own resolution.
 * Roboflow trains on square images and stretches anything else to fit, so a
 * whole landscape frame would train on vehicles squashed narrower than any
 * the model is shown on the road.
 */
const cropToScannedSquare = async (
  image: Blob,
  center?: FramePoint,
  requestedSide?: number,
): Promise<SquareCrop> => {
  const bitmap = await createImageBitmap(image);
  const frame = { width: bitmap.width, height: bitmap.height };
  const region = centerCropRegion(
    frame.width,
    frame.height,
    center,
    requestedSide,
  );
  const side = Math.round(region.side);
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  try {
    canvas
      .getContext("2d")
      ?.drawImage(
        bitmap,
        region.sx,
        region.sy,
        region.side,
        region.side,
        0,
        0,
        side,
        side,
      );
    const cropped = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/jpeg", SAVED_FRAME_JPEG_QUALITY);
    });
    if (!cropped) {
      throw new Error("JPEG encode failed");
    }
    return { image: cropped, frame, region };
  } finally {
    bitmap.close();
    // WebKit reclaims a dropped canvas's backing store lazily.
    canvas.width = 0;
    canvas.height = 0;
  }
};

/**
 * The square of a frame to show beside the verdict question: centered on the
 * highest-scoring detection with some road around it, and slid back inside
 * the frame instead of shrunk when the vehicle sits at an edge. With nothing
 * detected it is the frame's middle.
 */
export const offerCutoutRegion = (
  frame: { width: number; height: number },
  detections: readonly Detection[],
): CutoutRegion => {
  const short = Math.min(frame.width, frame.height);
  const top = firstBy(detections, [({ score }) => score, "desc"]);
  if (!top) {
    return {
      sx: (frame.width - short) / 2,
      sy: (frame.height - short) / 2,
      side: short,
    };
  }
  const { xmin, xmax, ymin, ymax } = top.box;
  const side = clamp(
    Math.max((xmax - xmin) * frame.width, (ymax - ymin) * frame.height) *
      OFFER_CUTOUT_SCALE,
    { min: Math.min(OFFER_CUTOUT_MIN_SIDE_PX, short), max: short },
  );
  const origin = (low: number, high: number, extent: number) =>
    clamp(((low + high) / 2) * extent - side / 2, {
      min: 0,
      max: extent - side,
    });
  return {
    sx: origin(xmin, xmax, frame.width),
    sy: origin(ymin, ymax, frame.height),
    side,
  };
};

/**
 * A small JPEG of a picture for the upload log, its longest side brought down
 * to UPLOAD_LOG_THUMBNAIL_SIDE and never scaled up.
 */
const shrinkToThumbnail = async (image: Blob): Promise<Blob> => {
  const bitmap = await createImageBitmap(image);
  const scale = Math.min(
    1,
    UPLOAD_LOG_THUMBNAIL_SIDE / Math.max(bitmap.width, bitmap.height),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  try {
    canvas
      .getContext("2d")
      ?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const shrunk = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/jpeg", UPLOAD_LOG_THUMBNAIL_QUALITY);
    });
    if (!shrunk) {
      throw new Error("JPEG encode failed");
    }
    return shrunk;
  } finally {
    bitmap.close();
    // WebKit reclaims a dropped canvas's backing store lazily.
    canvas.width = 0;
    canvas.height = 0;
  }
};

const measurePicture = async (image: Blob) => {
  const bitmap = await createImageBitmap(image);
  const size = { width: bitmap.width, height: bitmap.height };
  bitmap.close();
  return size;
};

const idbRequest = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("IndexedDB request failed"));
    };
  });

/**
 * Opens a one-store database on first use and hands out that store inside a
 * fresh transaction per call.
 */
const lazyObjectStore = (
  databaseName: string,
  storeName: string,
  options: IDBObjectStoreParameters,
) => {
  let opening: Promise<IDBDatabase> | undefined;
  const open = () => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = window.indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(storeName, options);
      };
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        // Forgotten, so the next call tries again instead of failing forever.
        opening = undefined;
        reject(request.error ?? new Error("IndexedDB open failed"));
      };
    });
    return opening;
  };
  return async (mode: IDBTransactionMode) =>
    (await open()).transaction(storeName, mode).objectStore(storeName);
};

/**
 * The on-device queue, in IndexedDB because that is the browser storage that
 * holds image data and survives the app being closed mid-drive.
 */
export const createIndexedDbSampleStore = (): SampleStore => {
  const store = lazyObjectStore(UPLOAD_QUEUE_DB_NAME, UPLOAD_QUEUE_STORE_NAME, {
    keyPath: "id",
  });
  return {
    put: async (sample) => {
      await idbRequest((await store("readwrite")).put(sample));
    },
    remove: async (id) => {
      await idbRequest((await store("readwrite")).delete(id));
    },
    first: async () => {
      const cursor = await idbRequest((await store("readonly")).openCursor());
      return cursor ? (cursor.value as QueuedSample) : undefined;
    },
    count: async () => idbRequest((await store("readonly")).count()),
  };
};

/**
 * Whether a logged frame landed, still has the picture it would be sent again
 * from, and is not among the images a project holds.
 */
export const isMissing = (
  { outcome, original, imageId }: UploadLogEntry,
  held: ReadonlySet<string>,
): boolean =>
  outcome === "uploaded" &&
  original === true &&
  (imageId === undefined || !held.has(imageId));

const isLoggedOriginal = (value: unknown): value is LoggedOriginal =>
  isPlainObject(value) &&
  value.image instanceof Blob &&
  Array.isArray(value.tags) &&
  value.tags.every(isString);

/**
 * The on-device upload log. Keys count up, so key order is the order frames
 * finished in, and the oldest entries are trimmed past UPLOAD_LOG_MAX.
 */
export const createIndexedDbUploadLog = (): UploadLog => {
  const store = lazyObjectStore(UPLOAD_LOG_DB_NAME, UPLOAD_LOG_STORE_NAME, {
    autoIncrement: true,
  });
  const originals = lazyObjectStore(
    UPLOAD_ORIGINALS_DB_NAME,
    UPLOAD_ORIGINALS_STORE_NAME,
    {},
  );
  return {
    add: async (entry, original) => {
      const kept = original !== undefined;
      const entries = await store("readwrite");
      const seq = await idbRequest(entries.add({ ...entry, original: kept }));
      if (kept) {
        await idbRequest((await originals("readwrite")).put(original, seq));
      }
      const excess =
        (await idbRequest((await store("readonly")).count())) - UPLOAD_LOG_MAX;
      if (excess > 0) {
        const trimmed = await store("readwrite");
        const oldest = await idbRequest(trimmed.getAllKeys(undefined, excess));
        const last = oldest[oldest.length - 1];
        if (last !== undefined) {
          const gone = IDBKeyRange.upperBound(last);
          await idbRequest(trimmed.delete(gone));
          await idbRequest((await originals("readwrite")).delete(gone));
        }
      }
    },
    remove: async (seq) => {
      await idbRequest((await store("readwrite")).delete(seq));
      await idbRequest((await originals("readwrite")).delete(seq));
    },
    rate: async (seq, rating, drawn) => {
      const entries = await store("readwrite");
      const held: unknown = await idbRequest(entries.get(seq));
      if (isUploadLogEntry(held)) {
        await idbRequest(entries.put({ ...held, rating, drawn }, seq));
      }
    },
    original: async (seq) => {
      const held: unknown = await idbRequest(
        (await originals("readonly")).get(seq),
      );
      return isLoggedOriginal(held) ? held : undefined;
    },
    missing: async (held) => {
      const entries = await store("readonly");
      return new Promise<number[]>((resolve, reject) => {
        const seqs: number[] = [];
        const walk = entries.openCursor();
        walk.onerror = () => {
          reject(walk.error ?? new Error("IndexedDB request failed"));
        };
        walk.onsuccess = () => {
          const cursor = walk.result;
          if (!cursor) {
            resolve(seqs);
            return;
          }
          const value: unknown = cursor.value;
          if (
            isUploadLogEntry(value) &&
            typeof cursor.key === "number" &&
            isMissing(value, held)
          ) {
            seqs.push(cursor.key);
          }
          cursor.continue();
        };
      });
    },
    named: async (prefix) => {
      const entries = await store("readonly");
      return new Promise((resolve, reject) => {
        const found: Pick<LoggedUpload, "seq" | "project" | "imageId">[] = [];
        const walk = entries.openCursor();
        walk.onerror = () => {
          reject(walk.error ?? new Error("IndexedDB request failed"));
        };
        walk.onsuccess = () => {
          const cursor = walk.result;
          if (!cursor) {
            resolve(found);
            return;
          }
          const value: unknown = cursor.value;
          if (
            isUploadLogEntry(value) &&
            typeof cursor.key === "number" &&
            value.name.startsWith(prefix)
          ) {
            const { project, imageId } = value;
            found.push({ seq: cursor.key, project, imageId });
          }
          cursor.continue();
        };
      });
    },
    get: async (seq) => {
      const held: unknown = await idbRequest(
        (await store("readonly")).get(seq),
      );
      return isUploadLogEntry(held) ? { ...held, seq } : undefined;
    },
    relocate: async (seq, project, imageId) => {
      const entries = await store("readwrite");
      const held: unknown = await idbRequest(entries.get(seq));
      if (isUploadLogEntry(held)) {
        await idbRequest(entries.put({ ...held, project, imageId }, seq));
      }
    },
    find: async (imageId) => {
      const entries = await store("readonly");
      return new Promise<LoggedUpload | undefined>((resolve, reject) => {
        // Newest first, one entry at a time, like every other read of the log.
        const walk = entries.openCursor(null, "prev");
        walk.onerror = () => {
          reject(walk.error ?? new Error("IndexedDB request failed"));
        };
        walk.onsuccess = () => {
          const cursor = walk.result;
          if (!cursor) {
            resolve(undefined);
            return;
          }
          const value: unknown = cursor.value;
          if (
            isUploadLogEntry(value) &&
            typeof cursor.key === "number" &&
            value.imageId === imageId
          ) {
            resolve({ ...value, seq: cursor.key });
            return;
          }
          cursor.continue();
        };
      });
    },
    list: async (limit) => {
      const entries = await store("readonly");
      const total = await idbRequest(entries.count());
      const newest: LoggedUpload[] = [];
      await new Promise<void>((resolve, reject) => {
        const walk = entries.openCursor(null, "prev");
        walk.onerror = () => {
          reject(walk.error ?? new Error("IndexedDB request failed"));
        };
        walk.onsuccess = () => {
          const cursor = walk.result;
          if (!cursor || newest.length >= limit) {
            resolve();
            return;
          }
          const value: unknown = cursor.value;
          if (isUploadLogEntry(value) && typeof cursor.key === "number") {
            newest.push({ ...value, seq: cursor.key });
          }
          cursor.continue();
        };
      });
      return { entries: newest, total };
    },
  };
};

/**
 * Sends saved frames to a Roboflow project, each cut down to the square the
 * detector scanned. A frame someone asked for by hand is never sent
 * unlabeled: it is held in the log until boxes are drawn on it, because it was
 * saved for what the detector missed and an unlabeled copy forgotten on
 * Roboflow can end up training as holding nothing. A detection always
 * waits for a thumbs up or down first, as does every frame while asking: up attaches the model's boxes, down marks the image as holding
 * nothing, and no answer within VERDICT_OFFER_MS counts as a thumbs down. The
 * next detection after a question closes opens a new one. Every
 * frame goes through the stored queue, so one taken with no signal uploads
 * when the connection returns, on a later launch if need be.
 */
export const createRoboflowUploader = ({
  store,
  log,
  fetchFn = (...args) => fetch(...args),
  crop = cropToScannedSquare,
  thumbnail = shrinkToThumbnail,
  measure = measurePicture,
}: RoboflowUploaderOptions): RoboflowUploader => {
  let target: RoboflowTarget | undefined;
  let pending: SavedCapture[] = [];
  let offerTimer: number | undefined;
  let asking = false;
  let retryTimer: number | undefined;
  let draining = false;
  let snapshot: UploadSnapshot = {
    awaitingVerdict: 0,
    queued: 0,
    uploaded: 0,
    landed: { correct: 0, wrong: 0, unrated: 0, drawn: 0 },
    collected: 0,
  };
  const listeners = new Set<() => void>();

  const publish = (patch: Partial<UploadSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const record = async (
    sample: QueuedSample,
    { workspace, project }: RoboflowTarget,
    outcome: UploadOutcome,
    imageId: string | undefined,
  ) => {
    try {
      await log.add(
        {
          name: sample.id,
          at: Date.now(),
          outcome,
          rating: ratingOf(sample),
          project: `${workspace}/${project}`,
          imageId,
          thumbnail: await thumbnail(sample.image).catch(() => undefined),
          boxes: sample.boxes,
          drawn: sample.drawn,
          confidence: sample.confidence,
          ratings: outcome === "uploaded" ? sample.ratings : undefined,
        },
        {
          image: sample.image,
          tags: sample.tags.filter(
            (tag) => !LABEL_TAGS.some((label) => label === tag),
          ),
        },
      );
    } catch {
      // A log that cannot be written must not stop the queue.
    }
  };

  // Whether a copy of the log is running, so a second tap cannot start another.
  let copying = false;

  const drain = async () => {
    if (draining || !target) {
      return;
    }
    draining = true;
    window.clearTimeout(retryTimer);
    try {
      for (;;) {
        publish({ queued: await store.count() });
        const next = await store.first();
        const destination = target;
        // Read again after the await: uploads may have been switched off.
        if (!next || !destination) {
          return;
        }
        let imageId = next.imageId;
        try {
          imageId ??= await uploadImage(fetchFn, destination, next);
          if (next.annotation !== undefined) {
            if (next.imageId === undefined) {
              await store.put({ ...next, imageId });
            }
            await uploadAnnotation(fetchFn, destination, imageId, next);
          }
          await store.remove(next.id);
          await record(next, destination, "uploaded", imageId);
          const rating = ratingOf(next);
          publish({
            uploaded: snapshot.uploaded + 1,
            landed: {
              ...snapshot.landed,
              [rating]: snapshot.landed[rating] + 1,
            },
            collected: snapshot.collected + collectedBy(next),
            failure: undefined,
          });
        } catch (error) {
          const failure = isUploadError(error) ? error.code : "offline";
          publish({ failure });
          if (failure !== "rejected") {
            if (failure === "offline" || failure === "busy") {
              retryTimer = window.setTimeout(() => {
                void drain();
              }, UPLOAD_RETRY_DELAY_MS);
            }
            return;
          }
          // Dropped, or one frame Roboflow refuses would block every frame
          // behind it for good.
          await store.remove(next.id);
          await record(next, destination, "refused", imageId);
        }
      }
    } catch {
      // The queue itself could not be read or written; the next frame retries.
    } finally {
      draining = false;
    }
  };

  const enqueue = async (sample: QueuedSample) => {
    try {
      // A full queue turns the newest frame away, keeping the ones a verdict
      // may already have been given for.
      if ((await store.count()) < UPLOAD_QUEUE_MAX) {
        await store.put(sample);
      }
      publish({ queued: await store.count() });
    } catch {
      // Storage refused the frame (private mode, quota). It is lost.
    }
    void drain();
  };

  /**
   * Queues a frame for upload. With no verdict it goes up unlabeled, to be
   * rated later from the log: its boxes ride along as the label a thumbs up
   * would give it.
   */
  const queueSaved = async (
    { capture, image, name }: SavedCapture,
    verdict?: Verdict,
  ) => {
    const tags = [
      ROBOFLOW_SOURCE_TAG,
      capture.trigger,
      ...(verdict ? [verdict] : []),
    ];
    // A frame that cannot be cropped still uploads, whole and unlabeled: its
    // boxes have no square to be placed in, and the tag carries the verdict.
    const square = await crop(image, capture.center, capture.side).catch(
      () => undefined,
    );
    const annotation =
      square && verdict
        ? buildVocAnnotation(
            name,
            square,
            verdict === "correct" ? capture.detections : [],
          )
        : undefined;
    await enqueue({
      id: name,
      image: square?.image ?? image,
      tags,
      annotation,
      boxes: square && fractionalBoxes(square, capture.detections),
      confidence: firstBy(capture.detections, [({ score }) => score, "desc"])
        ?.score,
      // A frame with nothing detected has no boxes to be right about.
      ratings: square && {
        wrong: buildVocAnnotation(name, square, []),
        correct:
          capture.detections.length > 0
            ? buildVocAnnotation(name, square, capture.detections)
            : undefined,
      },
    });
  };

  /**
   * Keeps a hand-saved frame in the log, unsent, for its boxes to be drawn.
   * Cut to the scanned square now, so the picture drawn on is the one sent.
   */
  const holdSaved = async ({ capture, image, name }: SavedCapture) => {
    const destination = target;
    if (!destination) {
      return;
    }
    const square = await crop(image, capture.center, capture.side).catch(
      () => undefined,
    );
    const picture = square?.image ?? image;
    try {
      await log.add(
        {
          name,
          at: Date.now(),
          outcome: "held",
          rating: "unrated",
          project: `${destination.workspace}/${destination.project}`,
          thumbnail: await thumbnail(picture).catch(() => undefined),
        },
        { image: picture, tags: [ROBOFLOW_SOURCE_TAG, capture.trigger] },
      );
    } catch {
      // Storage refused the frame (private mode, quota). It is lost.
    }
  };

  const isByHand = ({ capture }: SavedCapture) => capture.trigger === "manual";

  /**
   * The frame the question is about. A hand-saved frame is asked about on its
   * own, oldest first, since each is a different picture; waiting detections
   * are one sighting, so the newest stands for them all.
   */
  const offeredOf = () => pending.find(isByHand) ?? pending.at(-1);

  /** Puts the question for whatever is waiting, or takes it down. */
  const offer = () => {
    window.clearTimeout(offerTimer);
    const shown = offeredOf();
    if (!shown) {
      if (snapshot.awaitingVerdict > 0) {
        publish({
          awaitingVerdict: 0,
          offered: undefined,
          offerEndsAt: undefined,
        });
      }
      return;
    }
    // Silence is an answer too, for everything waiting, so a run of questions
    // nobody answers closes at once. The glass counts it down.
    offerTimer = window.setTimeout(() => {
      settle(takePending(), undefined);
    }, VERDICT_OFFER_MS);
    publish({
      awaitingVerdict: pending.length,
      offered: shown.capture,
      offerEndsAt: Date.now() + VERDICT_OFFER_MS,
    });
  };

  const takePending = (): SavedCapture[] => {
    const taken = pending;
    pending = [];
    offer();
    return taken;
  };

  /** Takes what one answer covers, leaving the rest to be asked about next. */
  const takeAnswered = (): SavedCapture[] => {
    const shown = offeredOf();
    const taken =
      shown && isByHand(shown)
        ? [shown]
        : pending.filter((saved) => !isByHand(saved));
    pending = pending.filter((saved) => !taken.includes(saved));
    offer();
    return taken;
  };

  /**
   * Answers the given frames, or with no answer gives each its default. A
   * frame with nothing detected has no boxes to be right about, so its other
   * answer is to hold it for its boxes to be drawn, and that is its default:
   * it was saved by hand for something the detector missed, and silence must
   * not mark it as holding nothing.
   */
  const settle = (
    frames: readonly SavedCapture[],
    answer: Verdict | undefined,
  ) => {
    for (const saved of frames) {
      const bare = saved.capture.detections.length === 0;
      const verdict = answer ?? (bare ? "correct" : "wrong");
      void (bare && verdict === "correct"
        ? holdSaved(saved)
        : queueSaved(saved, verdict));
    }
  };

  /**
   * Replaces how a logged frame is labeled on Roboflow. An unrated frame
   * takes its annotation in place; a labeled one is deleted and queued to
   * upload again from the kept picture.
   */
  const relabel = async (
    entry: Parameters<RoboflowUploader["rate"]>[0],
    {
      rating,
      annotation,
      drawn,
    }: {
      rating: Rating;
      annotation: string | undefined;
      drawn?: readonly NormalizedBox[];
    },
  ): Promise<RateOutcome> => {
    const { seq, name, project, imageId, ratings } = entry;
    const place = parseRoboflowProject(project);
    if (!target || !place || imageId === undefined) {
      return "rejected";
    }
    const destination = { ...target, ...place };
    try {
      if (entry.rating === "unrated" && rating !== "unrated") {
        await uploadAnnotation(fetchFn, destination, imageId, {
          id: name,
          annotation,
        });
        // Roboflow has the label either way; a log that cannot be written
        // only leaves the frame reading as unrated here.
        await log.rate(seq, rating, drawn).catch(() => undefined);
        if (rating !== "wrong") {
          publish({ collected: snapshot.collected + 1 });
        }
        return "rated";
      }
      // Read before anything is deleted: with no picture to send again, the
      // delete below would simply lose the frame.
      const original = await log.original(seq).catch(() => undefined);
      if (!original) {
        return "rejected";
      }
      // Deleted before it is queued, never after: a frame uploaded while
      // Roboflow still holds it comes back as the one about to be deleted.
      await deleteImage(fetchFn, destination, imageId);
      await store.put({
        id: name,
        image: original.image,
        tags: [...original.tags, ...(rating === "unrated" ? [] : [rating])],
        annotation,
        boxes: entry.boxes,
        confidence: entry.confidence,
        drawn,
        ratings,
        counted:
          entry.rating === "correct" || entry.rating === "drawn"
            ? true
            : undefined,
      });
      // The upload writes its own entry when it lands.
      await log.remove(seq).catch(() => undefined);
      publish({ queued: await store.count().catch(() => snapshot.queued) });
      void drain();
      return "requeued";
    } catch (error) {
      return isUploadError(error) ? error.code : "rejected";
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    setTarget: (next) => {
      target = next;
      if (next) {
        void drain();
        return;
      }
      // Dropped: a detection is only ever sent with a verdict on it.
      takePending();
      window.clearTimeout(retryTimer);
    },
    accept: (saved) => {
      if (!target) {
        return false;
      }
      const byHand = saved.capture.trigger === "manual";
      if (byHand && !asking) {
        void holdSaved(saved);
        return true;
      }
      // Not a question for the glass: a driver would be asked about every
      // lookalike the detector had already turned down.
      if (saved.capture.trigger === "rejected") {
        void queueSaved(saved);
        return true;
      }
      // A detection is sent with a verdict or not at all, whatever the glass
      // is showing: this is the one place it could slip through unrated, so
      // nothing here depends on the view. A full question drops its oldest
      // waiting frame to make room.
      pending = [...pending, saved].slice(-VERDICT_PENDING_MAX);
      offer();
      return true;
    },
    setAsking: (next) => {
      asking = next;
    },
    resolve: (verdict) => {
      settle(takeAnswered(), verdict);
    },
    discard: () => {
      takeAnswered();
    },
    flush: () => {
      void drain();
    },
    rate: async (entry, rating) => {
      const annotation =
        rating === "unrated" ? undefined : entry.ratings?.[rating];
      return rating === entry.rating ||
        (rating !== "unrated" && annotation === undefined)
        ? "rejected"
        : relabel(entry, { rating, annotation });
    },
    annotate: async (entry, boxes) => {
      try {
        const original = await log.original(entry.seq);
        if (!original) {
          return "rejected";
        }
        const size = await measure(original.image);
        const annotation = buildDrawnAnnotation(entry.name, size, boxes);
        /**
         * Queues a close-up of each drawn box beside the frame itself, so the
         * dataset holds the vehicle both as a full view shows it and as a
         * second look would. A close-up that cannot be cut is left out.
         */
        const queueLooks = async () => {
          const stem = entry.name.replace(/\.[^.]+$/, "");
          const looks = drawnLooks(boxes, size);
          // The close-ups of an earlier drawing show boxes that have since
          // moved. Deleted before the new ones are queued, never after:
          // Roboflow answers an upload of a picture it still holds with the
          // image about to be deleted. One it will not let go stays logged.
          const stale = await log.named(`${stem}-look`).catch(() => []);
          for (const old of stale) {
            const place = parseRoboflowProject(old.project);
            try {
              if (target && place && old.imageId !== undefined) {
                await deleteImage(
                  fetchFn,
                  { ...target, ...place },
                  old.imageId,
                );
              }
              await log.remove(old.seq);
            } catch {
              // Left on Roboflow and in the log, to be deleted by hand.
            }
          }
          for (const [index, look] of looks.entries()) {
            try {
              const cut = await crop(original.image, look.center, look.side);
              const id = `${stem}-look${index + 1}.jpg`;
              const side = Math.round(cut.region.side);
              await store.put({
                id,
                image: cut.image,
                tags: [...original.tags, "drawn", ROBOFLOW_LOOK_TAG],
                annotation: buildDrawnAnnotation(
                  id,
                  { width: side, height: side },
                  look.boxes,
                ),
                drawn: look.boxes,
              });
            } catch {
              // The frame itself is already on its way.
            }
          }
          if (looks.length > 0) {
            publish({
              queued: await store.count().catch(() => snapshot.queued),
            });
            void drain();
          }
        };
        // Nothing drawn, or nothing with any area, would mark the frame as
        // holding nothing, which is the wrong verdict's job.
        if (!annotation.includes("<object>")) {
          return "rejected";
        }
        if (entry.outcome !== "held") {
          const outcome = await relabel(entry, {
            rating: "drawn",
            annotation,
            drawn: boxes,
          });
          if (outcome === "rated" || outcome === "requeued") {
            await queueLooks();
          }
          return outcome;
        }
        if (!target) {
          return "rejected";
        }
        // Sent for the first time, so there is nothing on Roboflow to replace.
        await store.put({
          id: entry.name,
          image: original.image,
          tags: [...original.tags, "drawn"],
          annotation,
          drawn: boxes,
        });
        await queueLooks();
        // The upload writes its own entry when it lands.
        await log.remove(entry.seq).catch(() => undefined);
        publish({ queued: await store.count().catch(() => snapshot.queued) });
        void drain();
        return "requeued";
      } catch {
        return "rejected";
      }
    },
    addPicture: async (destination, image, boxes) => {
      try {
        // With nothing boxed the picture goes up whole-square with an empty
        // annotation, which is how Roboflow is told it holds nothing to find.
        // It carries the tag a thumbs down does, since that is what one means.
        const empty = boxes.length === 0;
        const squares: Pick<DrawnLook, "boxes" | "center" | "side">[] = empty
          ? [{ boxes: [], center: { x: 0.5, y: 0.5 }, side: Infinity }]
          : importSquares(boxes, await measure(image));
        const rating: Rating = empty ? "wrong" : "drawn";
        const stem = importStem(new Date());
        const tags = [ROBOFLOW_SOURCE_TAG, ROBOFLOW_IMPORT_TAG, rating];
        // Everything is cut before any of it is sent, so a picture that
        // cannot be cut sends nothing instead of part of itself.
        const samples: QueuedSample[] = [];
        for (const [index, square] of squares.entries()) {
          const cut = await crop(image, square.center, square.side);
          const name = `${stem}${squares.length > 1 ? `-${index + 1}` : ""}`;
          const side = Math.round(cut.region.side);
          const size = { width: side, height: side };
          samples.push({
            id: `${name}.jpg`,
            image: cut.image,
            tags,
            annotation: buildDrawnAnnotation(`${name}.jpg`, size, square.boxes),
            drawn: empty ? undefined : square.boxes,
          });
          for (const [at, look] of drawnLooks(square.boxes, size).entries()) {
            const close = await crop(cut.image, look.center, look.side);
            const id = `${name}-look${at + 1}.jpg`;
            const edge = Math.round(close.region.side);
            samples.push({
              id,
              image: close.image,
              tags: [...tags, ROBOFLOW_LOOK_TAG],
              annotation: buildDrawnAnnotation(
                id,
                { width: edge, height: edge },
                look.boxes,
              ),
              drawn: look.boxes,
            });
          }
        }
        if (samples.length === 0) {
          return "rejected";
        }
        for (const sample of samples) {
          const imageId = await uploadImage(fetchFn, destination, sample);
          await uploadAnnotation(fetchFn, destination, imageId, sample);
          await record(sample, destination, "uploaded", imageId);
          publish({
            uploaded: snapshot.uploaded + 1,
            landed: {
              ...snapshot.landed,
              [rating]: snapshot.landed[rating] + 1,
            },
            collected: snapshot.collected + collectedBy(sample),
          });
        }
        return "rated";
      } catch (error) {
        return isUploadError(error) ? error.code : "rejected";
      }
    },
    remove: async ({ outcome, seq, project, imageId }) => {
      if (outcome === "held") {
        try {
          await log.remove(seq);
          return undefined;
        } catch {
          return "rejected";
        }
      }
      const place = parseRoboflowProject(project);
      if (!target || !place || imageId === undefined) {
        return "rejected";
      }
      try {
        await deleteImage(fetchFn, { ...target, ...place }, imageId);
      } catch (error) {
        return isUploadError(error) ? error.code : "offline";
      }
      // Kept on a failure above, so the frame can still be found and retried.
      await log.remove(seq).catch(() => undefined);
      return undefined;
    },
    readProject: async (offset, limit) => {
      if (!target) {
        return { failure: "rejected" };
      }
      try {
        return await listProjectImages(fetchFn, target, offset, limit);
      } catch (error) {
        return { failure: isUploadError(error) ? error.code : "offline" };
      }
    },
    countMissing: async () => {
      if (!target) {
        return 0;
      }
      try {
        const held = await projectImageIds(fetchFn, target);
        return (await log.missing(held)).length;
      } catch {
        return 0;
      }
    },
    copyLog: async (onProgress) => {
      const progress = { copied: 0, skipped: 0, of: 0 };
      const destination = target;
      if (!destination || copying) {
        return { ...progress, failure: "rejected" };
      }
      copying = true;
      try {
        const place = `${destination.workspace}/${destination.project}`;
        const held = await projectImageIds(fetchFn, destination);
        const seqs = await log.missing(held);
        progress.of = seqs.length;
        onProgress?.({ ...progress });
        for (const seq of seqs) {
          const entry = await log.get(seq);
          const original = entry && (await log.original(seq));
          // Read again: one deleted or moved since the list was made is left.
          if (!entry || !original || !isMissing(entry, held)) {
            progress.skipped += 1;
            onProgress?.({ ...progress });
            continue;
          }
          const { name, rating } = entry;
          const annotation =
            rating === "drawn"
              ? buildDrawnAnnotation(
                  name,
                  await measure(original.image),
                  entry.drawn ?? [],
                )
              : rating === "unrated"
                ? undefined
                : entry.ratings?.[rating];
          const sample: QueuedSample = {
            id: name,
            image: original.image,
            // A rating with no file to attach goes up as the unrated frame it
            // would then be on Roboflow.
            tags: [...original.tags, ...(annotation ? [rating] : [])],
            annotation,
          };
          try {
            const imageId = await uploadImage(fetchFn, destination, sample);
            if (annotation !== undefined) {
              await uploadAnnotation(fetchFn, destination, imageId, sample);
            }
            await log.relocate(seq, place, imageId);
            progress.copied += 1;
          } catch (error) {
            const failure = isUploadError(error) ? error.code : "offline";
            // One frame Roboflow refuses must not stop the rest; anything
            // else would fail the same way for every frame after it.
            if (failure !== "rejected") {
              return { ...progress, failure };
            }
            progress.skipped += 1;
          }
          onProgress?.({ ...progress });
        }
        return progress;
      } catch (error) {
        return {
          ...progress,
          failure: isUploadError(error) ? error.code : "rejected",
        };
      } finally {
        copying = false;
      }
    },
    findLogged: (imageId) => log.find(imageId).catch(() => undefined),
    labelProjectImage: async ({ id, name }, size, boxes) => {
      if (!target) {
        return "rejected";
      }
      try {
        const { conflict } = await uploadAnnotation(fetchFn, target, id, {
          id: name ?? `${id}.jpg`,
          annotation: buildDrawnAnnotation(name ?? `${id}.jpg`, size, boxes),
        });
        return conflict ? "conflict" : "rated";
      } catch (error) {
        return isUploadError(error) ? error.code : "rejected";
      }
    },
    removeProjectImage: async (id) => {
      if (!target) {
        return "rejected";
      }
      try {
        await deleteImage(fetchFn, target, id);
        return undefined;
      } catch (error) {
        return isUploadError(error) ? error.code : "offline";
      }
    },
    removeProjectImages: async (ids) => {
      const removed: string[] = [];
      if (!target) {
        return { removed, failure: "rejected" };
      }
      for (const batch of chunk([...ids], PROJECT_DELETE_BATCH)) {
        try {
          await deleteImages(fetchFn, target, batch);
        } catch (error) {
          return {
            removed,
            failure: isUploadError(error) ? error.code : "offline",
          };
        }
        removed.push(...batch);
        // A log that cannot be read or written only leaves stale entries.
        for (const id of batch) {
          const entry = await log.find(id).catch(() => undefined);
          if (entry) {
            await log.remove(entry.seq).catch(() => undefined);
          }
        }
      }
      return { removed };
    },
    readProjectImage: async (id) =>
      target
        ? readImageUrls(fetchFn, target, id).catch(() => undefined)
        : undefined,
    readOriginal: (seq) =>
      log
        .original(seq)
        .then((original) => original?.image)
        .catch(() => undefined),
    readLog: (limit) =>
      log.list(limit).catch(() => ({ entries: [], total: 0 })),
  };
};
