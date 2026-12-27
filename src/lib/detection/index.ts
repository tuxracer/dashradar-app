import type { Detection, NormalizedBox } from "@/types";
import { isRawDetection } from "@/types";
import { centerCropRegion } from "@/workers/detection/inference";
import type { FramePoint } from "@/workers/detection/inference";
import { iou } from "@/lib/detectionTracker";
import {
  DUPLICATE_IOU_THRESHOLD,
  NORMALIZED_CLASSES,
  OWN_HOOD_MAX_BOTTOM_GAP,
  OWN_HOOD_MAX_HEIGHT,
  OWN_HOOD_MIN_WIDTH,
} from "./consts";

export * from "./consts";

export type Size = { width: number; height: number };

export type PixelBox = {
  left: number;
  top: number;
  width: number;
  height: number;
};

/**
 * One frame's detections shaped for the HUD; `top` drives the brackets. The contact
 * card picks separately, off the frame's raw detections rather than this coasted
 * set, so the two agree on a live frame and drift apart while a track coasts.
 */
export type HudModel = {
  top: Detection | undefined;
  /**
   * Whether the frame held anything at or above FAINT_THRESHOLD, alert or
   * not. Per frame, never coasted, and never a detection in its own right.
   */
  faint?: boolean;
};

/**
 * Whether a box is the camera car's own hood rather than a road contact: nearly
 * the scanned region's full width, short, and pinned to the region's bottom
 * edge. A dash mount puts the hood in every frame and the model rightly calls
 * it a car, so its unmistakable shape is what tells it apart. Everything is
 * measured against `scanRegion` because that is the whole world the model saw;
 * a box cannot span more of the frame than the region lets it.
 */
export const isOwnHood = (
  box: NormalizedBox,
  scanRegion: NormalizedBox,
): boolean => {
  const regionWidth = scanRegion.xmax - scanRegion.xmin;
  const regionHeight = scanRegion.ymax - scanRegion.ymin;
  if (regionWidth <= 0 || regionHeight <= 0) {
    return false;
  }
  const relWidth = (box.xmax - box.xmin) / regionWidth;
  const relHeight = (box.ymax - box.ymin) / regionHeight;
  const bottomGap = (scanRegion.ymax - box.ymax) / regionHeight;
  return (
    relWidth >= OWN_HOOD_MIN_WIDTH &&
    relHeight <= OWN_HOOD_MAX_HEIGHT &&
    bottomGap <= OWN_HOOD_MAX_BOTTOM_GAP
  );
};

/**
 * The class a detection surfaces as: folded through NORMALIZED_CLASSES where
 * the raw labels are one thing to us, otherwise the checkpoint's own word.
 * Exact match on the lowercased label, so "fire truck" from a custom
 * checkpoint keeps its name while "truck" folds.
 */
export const normalizeClassLabel = (label: string): string =>
  NORMALIZED_CLASSES[label.toLowerCase()] ?? label;

/**
 * Collapse same-class boxes sitting on one object into the strongest one. The
 * head scores classes independently, so a vehicle the model is torn about can
 * fire as overlapping car and truck queries in a single frame; after the class
 * fold those are the same class, and the extra one would spawn a parallel
 * track whose id and color then trade places with the original every flicker.
 * Only the fold makes this dedupe possible: before it the pair disagreed on
 * class, which is exactly why it survived the model's own suppression.
 */
const dedupeDetections = (detections: Detection[]): Detection[] => {
  const kept: Detection[] = [];
  for (const candidate of [...detections].sort((a, b) => b.score - a.score)) {
    const duplicate = kept.some(
      (winner) =>
        winner.label === candidate.label &&
        iou(winner.box, candidate.box) >= DUPLICATE_IOU_THRESHOLD,
    );
    if (!duplicate) {
      kept.push(candidate);
    }
  }
  return kept;
};

/**
 * Validate raw worker output and keep what clears the threshold, which the
 * caller hands in: the threshold in force is one value held in settings, and
 * a default here would be a second one. There is no
 * allowlist: every label the model emits is kept, though it surfaces as its
 * normalized class and same-class duplicates collapse to the strongest box.
 * With a `scanRegion`, boxes shaped like the camera car's own hood are dropped
 * too, whatever their class, so the driver's own car never drives the alert.
 */
export const enrichDetections = (
  raw: unknown,
  threshold: number,
  scanRegion?: NormalizedBox,
): Detection[] => {
  if (!Array.isArray(raw)) {
    return [];
  }
  const enriched = raw.filter(isRawDetection).flatMap((candidate) => {
    if (candidate.score < threshold) {
      return [];
    }
    if (scanRegion && isOwnHood(candidate.box, scanRegion)) {
      return [];
    }
    const label = normalizeClassLabel(candidate.label);
    const detection: Detection = {
      label,
      score: candidate.score,
      box: candidate.box,
    };
    if (label !== candidate.label) {
      detection.rawLabel = candidate.label;
    }
    return [detection];
  });
  return dedupeDetections(enriched);
};

/** Shape one frame's detections into what the HUD renders. */
export const buildHudModel = (detections: Detection[]): HudModel => {
  const top = detections.reduce<Detection | undefined>(
    (best, candidate) =>
      best === undefined || candidate.score > best.score ? candidate : best,
    undefined,
  );
  return { top };
};

/** Scale factor for a video rendered `object-fit: contain` in the viewport. */
export const containScale = (video: Size, viewport: Size): number =>
  Math.min(viewport.width / video.width, viewport.height / video.height);

/**
 * Map a normalized box onto the viewport for a video rendered `object-fit:
 * contain`. Fitting rather than cropping is what lets the detection view show
 * every box: under cover, one near the frame edge lands in the cropped margin.
 */
export const mapBoxToViewport = (
  box: NormalizedBox,
  video: Size,
  viewport: Size,
): PixelBox => {
  const scale = containScale(video, viewport);
  const displayedWidth = video.width * scale;
  const displayedHeight = video.height * scale;
  const offsetX = (viewport.width - displayedWidth) / 2;
  const offsetY = (viewport.height - displayedHeight) / 2;
  return {
    left: offsetX + box.xmin * displayedWidth,
    top: offsetY + box.ymin * displayedHeight,
    width: (box.xmax - box.xmin) * displayedWidth,
    height: (box.ymax - box.ymin) * displayedHeight,
  };
};

/**
 * Re-express a full-frame normalized box against the scanned region, itself a
 * full-frame normalized box, so it can be drawn over a picture of that region
 * alone. A box reaching past the region comes back outside 0..1.
 */
export const mapBoxToRegion = (
  box: NormalizedBox,
  region: NormalizedBox,
): NormalizedBox => {
  const width = region.xmax - region.xmin;
  const height = region.ymax - region.ymin;
  return {
    xmin: (box.xmin - region.xmin) / width,
    ymin: (box.ymin - region.ymin) / height,
    xmax: (box.xmax - region.xmin) / width,
    ymax: (box.ymax - region.ymin) / height,
  };
};

/**
 * The region of a frame the model is actually shown, as a full-frame normalized
 * box. The detection view outlines it so a vehicle outside the crop reads as
 * never scanned rather than as a miss. Built on the worker's own
 * centerCropRegion, so the outline cannot drift from the crop.
 */
export const scanRegionBox = (
  frame: Size,
  center?: FramePoint,
  requestedSide?: number,
): NormalizedBox => {
  const { sx, sy, side } = centerCropRegion(
    frame.width,
    frame.height,
    center,
    requestedSide,
  );
  return {
    xmin: sx / frame.width,
    ymin: sy / frame.height,
    xmax: (sx + side) / frame.width,
    ymax: (sy + side) / frame.height,
  };
};
