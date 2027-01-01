import { APP_RELEASE } from "@/lib/appRelease";
import { APP_URL } from "@/lib/branding";
import { SAVED_FRAME_JPEG_QUALITY } from "@/workers/detection/consts";
import {
  DASHRADAR_XMP_NAMESPACE,
  DETECTION_SAVE_MIN_INTERVAL_MS,
  DOWNLOAD_URL_LIFETIME_MS,
  JPEG_SEGMENT_MAX_PAYLOAD_BYTES,
  SAVED_FILE_PREFIX,
  XMP_NUMBER_DECIMALS,
  XMP_SEGMENT_HEADER,
} from "./consts";
import type {
  DetectionCapture,
  DetectionSaver,
  SavedCapture,
  SpacedTrigger,
} from "./types";

export * from "./consts";
export * from "./types";

const pad = (value: number, length = 2) => String(value).padStart(length, "0");

/**
 * A saved image's name, from the local time it was taken, so names sort. A
 * frame saved by hand says so, since those are the ones to label from scratch.
 * So does a look that was rejected, since nothing in it cleared the threshold,
 * and so does any frame a second look produced, since its detections were made
 * on a closer picture than the full view's. `part` tells apart the squares one
 * hand-saved frame was split into, which share an instant.
 */
export const savedFileName = (
  at: Date,
  capture: DetectionCapture,
  part?: number,
): string =>
  `${SAVED_FILE_PREFIX}-${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}` +
  `-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}` +
  `-${pad(at.getMilliseconds(), 3)}${capture.trigger === "detection" ? "" : `-${capture.trigger}`}` +
  `${capture.side === undefined ? "" : "-zoomed"}${part === undefined ? "" : `-${part}`}.jpg`;

/**
 * A number as XMP text. Rounded because a box edge computed by subtraction picks
 * up float noise, and readers hand a 17-digit value back as a string.
 */
const xmpNumber = (value: number): string =>
  String(Number(value.toFixed(XMP_NUMBER_DECIMALS)));

/** Labels come out of a model file's metadata, so they are untrusted text. */
export const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/**
 * The XMP packet describing a capture. Each detection is an IPTC image region,
 * a rectangle in fractions of the image, so any IPTC-aware tool can read the
 * boxes and labels; the score and scan settings have no standard field and sit
 * in this app's own namespace.
 */
export const buildXmpPacket = (capture: DetectionCapture, at: Date): string => {
  const regions = capture.detections
    .map(({ label, rawLabel, score, box }) =>
      [
        `<rdf:li rdf:parseType="Resource">`,
        `<Iptc4xmpExt:RegionBoundary rdf:parseType="Resource">`,
        `<Iptc4xmpExt:rbShape>rectangle</Iptc4xmpExt:rbShape>`,
        `<Iptc4xmpExt:rbUnit>relative</Iptc4xmpExt:rbUnit>`,
        `<Iptc4xmpExt:rbX>${xmpNumber(box.xmin)}</Iptc4xmpExt:rbX>`,
        `<Iptc4xmpExt:rbY>${xmpNumber(box.ymin)}</Iptc4xmpExt:rbY>`,
        `<Iptc4xmpExt:rbW>${xmpNumber(box.xmax - box.xmin)}</Iptc4xmpExt:rbW>`,
        `<Iptc4xmpExt:rbH>${xmpNumber(box.ymax - box.ymin)}</Iptc4xmpExt:rbH>`,
        `</Iptc4xmpExt:RegionBoundary>`,
        `<Iptc4xmpExt:Name><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(label)}</rdf:li></rdf:Alt></Iptc4xmpExt:Name>`,
        `<dashradar:Score>${xmpNumber(score)}</dashradar:Score>`,
        rawLabel === undefined
          ? ""
          : `<dashradar:RawLabel>${escapeXml(rawLabel)}</dashradar:RawLabel>`,
        `</rdf:li>`,
      ].join(""),
    )
    .join("");
  return [
    `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>`,
    `<x:xmpmeta xmlns:x="adobe:ns:meta/">`,
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`,
    `<rdf:Description rdf:about=""`,
    ` xmlns:xmp="http://ns.adobe.com/xap/1.0/"`,
    ` xmlns:Iptc4xmpCore="http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/"`,
    ` xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/"`,
    ` xmlns:dashradar="${DASHRADAR_XMP_NAMESPACE}"`,
    // A full instant rather than a date, so UTC is the unambiguous form.
    ` xmp:CreateDate="${at.toISOString()}"`,
    // Name, version, and commit of the build, which says which decode and
    // filters produced these boxes.
    ` xmp:CreatorTool="${escapeXml(APP_RELEASE)}"`,
    ` dashradar:Trigger="${capture.trigger}"`,
    ` dashradar:Model="${escapeXml(capture.model)}"`,
    ` dashradar:ConfidenceThreshold="${capture.confidenceThreshold}">`,
    `<Iptc4xmpCore:CreatorContactInfo rdf:parseType="Resource">`,
    `<Iptc4xmpCore:CiUrlWork>${escapeXml(APP_URL)}</Iptc4xmpCore:CiUrlWork>`,
    `</Iptc4xmpCore:CreatorContactInfo>`,
    `<Iptc4xmpExt:ImageRegion><rdf:Bag>${regions}</rdf:Bag></Iptc4xmpExt:ImageRegion>`,
    `</rdf:Description></rdf:RDF></x:xmpmeta>`,
    `<?xpacket end="w"?>`,
  ].join("");
};

const SOI_BYTES = 2;
const MARKER_BYTES = 2;
const JFIF_MARKER = 0xffe0;
const XMP_MARKER = 0xffe1;

/**
 * Where a new segment goes: after the JFIF header when there is one, since JFIF
 * requires its own segment to come first, otherwise straight after the start
 * marker.
 */
const insertionOffset = async (image: Blob): Promise<number> => {
  const head = new DataView(
    await image.slice(0, SOI_BYTES + MARKER_BYTES + 2).arrayBuffer(),
  );
  return head.byteLength === SOI_BYTES + MARKER_BYTES + 2 &&
    head.getUint16(SOI_BYTES) === JFIF_MARKER
    ? SOI_BYTES + MARKER_BYTES + head.getUint16(SOI_BYTES + MARKER_BYTES)
    : SOI_BYTES;
};

/**
 * A copy of the JPEG with the packet embedded as its XMP segment. The image
 * data is not re-encoded. A packet too large for one segment leaves the image
 * as it was, which no realistic number of detections reaches.
 */
export const embedXmp = async (image: Blob, packet: string): Promise<Blob> => {
  const payload = new TextEncoder().encode(XMP_SEGMENT_HEADER + packet);
  if (payload.byteLength > JPEG_SEGMENT_MAX_PAYLOAD_BYTES) {
    return image;
  }
  const lead = new DataView(new ArrayBuffer(MARKER_BYTES + 2));
  lead.setUint16(0, XMP_MARKER);
  // The length counts its own two bytes but not the marker's.
  lead.setUint16(MARKER_BYTES, payload.byteLength + 2);
  const offset = await insertionOffset(image);
  return new Blob(
    [image.slice(0, offset), lead, payload, image.slice(offset)],
    { type: image.type },
  );
};

/**
 * JPEG-encode the frame a video element is showing right now, at the video's
 * own size. Undefined when there is no frame to take or the encode fails.
 */
export const encodeVideoFrame = (
  video: HTMLVideoElement,
): Promise<Blob | undefined> =>
  new Promise((resolve) => {
    if (video.videoWidth === 0 || video.videoHeight === 0) {
      resolve(undefined);
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const release = () => {
      // WebKit reclaims a dropped canvas's backing store lazily.
      canvas.width = 0;
      canvas.height = 0;
    };
    try {
      canvas.getContext("2d")?.drawImage(video, 0, 0);
      canvas.toBlob(
        (blob) => {
          release();
          resolve(blob ?? undefined);
        },
        "image/jpeg",
        SAVED_FRAME_JPEG_QUALITY,
      );
    } catch {
      release();
      resolve(undefined);
    }
  });

/** Hand a blob to the browser's download manager under a file name. */
const downloadBlob = (blob: Blob, name: string): void => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, DOWNLOAD_URL_LIFETIME_MS);
};

/**
 * Saves detection frames, one JPEG per capture with its boxes embedded as XMP,
 * no more often than DETECTION_SAVE_MIN_INTERVAL_MS. A frame goes to the
 * device's own downloads folder unless `upload` takes it.
 */
export const createDetectionSaver = ({
  download = downloadBlob,
  upload,
}: {
  /** Test seam: defaults to a real browser download. */
  download?: (blob: Blob, name: string) => void;
  /**
   * Offered each frame first. Returning false leaves it to the download, which
   * is how an uploader that is switched off stays out of the way.
   */
  upload?: (saved: SavedCapture) => boolean;
} = {}): DetectionSaver => {
  const lastSavedAt = new Map<SpacedTrigger, number>();
  const due = (trigger: SpacedTrigger = "detection") => {
    const last = lastSavedAt.get(trigger);
    return (
      last === undefined ||
      performance.now() - last >= DETECTION_SAVE_MIN_INTERVAL_MS
    );
  };
  const write = (capture: DetectionCapture) => {
    const at = new Date();
    const name = savedFileName(at, capture);
    void embedXmp(capture.image, buildXmpPacket(capture, at))
      // The picture is worth keeping even if its metadata could not be added.
      .catch(() => capture.image)
      .then((image) => {
        if (!upload?.({ capture, image, name })) {
          download(image, name);
        }
      });
  };
  return {
    due,
    save: (capture) => {
      const { trigger } = capture;
      if (
        trigger === "manual" ||
        !due(trigger) ||
        (trigger === "detection" && capture.detections.length === 0)
      ) {
        return;
      }
      lastSavedAt.set(trigger, performance.now());
      write(capture);
    },
    // Leaves the interval alone: a frame taken by hand is no reason to hold
    // back the next one the detector finds.
    saveNow: (capture, centers = []) => {
      if (centers.length < 2) {
        write({ ...capture, center: centers[0] ?? capture.center });
        return;
      }
      const at = new Date();
      void embedXmp(capture.image, buildXmpPacket(capture, at))
        .catch(() => capture.image)
        .then((image) => {
          const taken = centers.map((center, index) =>
            upload?.({
              capture: { ...capture, center },
              image,
              name: savedFileName(at, capture, index + 1),
            }),
          );
          if (!taken.some(Boolean)) {
            download(image, savedFileName(at, capture));
          }
        });
    },
  };
};
