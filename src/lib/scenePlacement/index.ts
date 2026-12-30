import { clamp, isDefined } from "remeda";
import type { Size } from "@/lib/detection";
import { predictBox } from "@/lib/detectionTracker";
import type { Track } from "@/lib/detectionTracker";
import {
  CORRIDOR_HALF_WIDTH_M,
  CORRIDOR_KINDS,
  CORRIDOR_SLACK_M,
  CORRIDOR_SPREAD,
  DRAW_RANGE_M,
  DRAW_RANGE_SLACK_M,
  HEIGHT_PRIORS,
  MAX_PLACEMENT_M,
  MIN_PLACEMENT_M,
  OWN_PATH_HALF_WIDTH_M,
  PASSING_SPEED_MPS,
  PASSING_SPEED_SLACK_MPS,
  SETTLE_MS,
  SIDE_ON_ASPECT,
  SIDE_ON_ASPECT_SLACK,
} from "./consts";
import type { HeightPrior, PlacedKind, ScenePlacement } from "./types";

export * from "./consts";
export * from "./types";

/** Degrees to radians. */
const deg2rad = (deg: number): number => (deg * Math.PI) / 180;

/** First height prior any of whose terms appears in the lowercased label. */
const matchHeightPrior = (label: string): HeightPrior | undefined => {
  const lowered = label.toLowerCase();
  return HEIGHT_PRIORS.find((prior) =>
    prior.terms.some((term) => lowered.includes(term)),
  );
};

/**
 * Kind for a detection label, or undefined when no prior matches. A strict
 * allowlist with no fallback on purpose: a label the priors do not know has
 * no height to range it with, so it is dropped rather than placed wrongly.
 */
export const matchPlacedKind = (label: string): PlacedKind | undefined =>
  matchHeightPrior(label)?.kind;

/**
 * Pinhole focal length in pixels for a camera whose full frame spans
 * `fovDeg` degrees horizontally. Boxes are normalized to the full frame and
 * `frameWidthPx` is the native video width, so both inputs describe the same
 * full-frame geometry whichever square was scanned.
 */
export const focalLengthPx = (fovDeg: number, frameWidthPx: number): number =>
  frameWidthPx / 2 / Math.tan(deg2rad(fovDeg) / 2);

/**
 * Places one track on the ground plane in ego-relative meters. The
 * similar-triangles ratio is axial depth, not slant range: a pinhole camera
 * scales an object's image by its depth alone, wherever it sits in the frame, and
 * lateral offset follows from that. Never compute a slant range first and
 * decompose it by bearing, which double-counts the cosine and pulls off-axis
 * objects too close. `rangeM` is for readouts only.
 *
 * With `atMs` the object is placed where the tracker's motion filter has it at
 * that moment, not where its last raw box was: range comes off a box's height,
 * and the raw box of a distant vehicle jitters by meters from scan to scan.
 */
export const placeTrack = (
  track: Track,
  frame: Size,
  fPx: number,
  atMs?: number,
): ScenePlacement | undefined => {
  const prior = matchHeightPrior(track.label);
  if (!prior) {
    return undefined;
  }
  const box = atMs === undefined ? track.box : predictBox(track, atMs);
  const inputs = [
    box.xmin,
    box.ymin,
    box.xmax,
    box.ymax,
    frame.width,
    frame.height,
  ];
  if (!inputs.every((value) => Number.isFinite(value))) {
    return undefined;
  }
  const hPx = (box.ymax - box.ymin) * frame.height;
  if (hPx <= 0) {
    return undefined;
  }
  const zM = clamp((fPx * prior.heightM) / hPx, {
    min: MIN_PLACEMENT_M,
    max: MAX_PLACEMENT_M,
  });
  const cxPx = ((box.xmin + box.xmax) / 2 - 0.5) * frame.width;
  const xM = (zM * cxPx) / fPx;
  return {
    id: track.id,
    color: track.color,
    kind: prior.kind,
    label: track.label,
    score: track.score,
    aspect: ((box.xmax - box.xmin) * frame.width) / hPx,
    // The filter's depth is one over the box height, the same quantity the
    // range above is built from, so its rate converts by the same factor.
    closingMps: (-track.motion.depth.rate * fPx * prior.heightM) / frame.height,
    ageMs: (atMs ?? track.lastSeenAt) - track.bornAt,
    xM,
    zM,
    elevationM: prior.elevationM,
    rangeM: Math.hypot(xM, zM),
    bearingRad: Math.atan2(cxPx, fPx),
  };
};

/**
 * Places every track that resolves to a height prior, dropping the rest.
 * Derives the focal length once from the field of view and the frame width.
 */
export const placeTracks = ({
  tracks,
  frame,
  fovDeg,
  atMs,
}: {
  tracks: readonly Track[];
  frame: Size;
  fovDeg: number;
  /** The moment to place them at, from each track's filtered motion. */
  atMs?: number;
}): ScenePlacement[] => {
  const fPx = focalLengthPx(fovDeg, frame.width);
  return tracks
    .map((track) => placeTrack(track, frame, fPx, atMs))
    .filter(isDefined);
};

/**
 * Half the width of the corridor of road ahead at a depth, in meters. Exported
 * so the scene can draw the same line the filter uses.
 */
export const corridorHalfWidthM = (zM: number): number =>
  CORRIDOR_HALF_WIDTH_M + CORRIDOR_SPREAD * zM;

/**
 * Whether a placed object belongs in the scene: near enough for its range to
 * be believed and, for ordinary traffic, on the road ahead and going the car's
 * way. A vehicle in the car's own path is always drawn. Anywhere else it has
 * to be inside the corridor, seen from behind rather than from the side, and
 * not closing at the speed of something being driven past.
 *
 * `drawn` is whether it is in the scene already, which loosens every limit so
 * an object at the edge of one does not blink in and out.
 */
export const worthDrawing = (
  placement: ScenePlacement,
  drawn: boolean,
): boolean => {
  if (placement.rangeM > DRAW_RANGE_M + (drawn ? DRAW_RANGE_SLACK_M : 0)) {
    return false;
  }
  if (!CORRIDOR_KINDS.includes(placement.kind)) {
    return true;
  }
  const offset = Math.abs(placement.xM);
  const slack = drawn ? CORRIDOR_SLACK_M : 0;
  if (offset <= OWN_PATH_HALF_WIDTH_M + slack) {
    return true;
  }
  return (
    offset <= corridorHalfWidthM(placement.zM) + slack &&
    placement.aspect <= SIDE_ON_ASPECT + (drawn ? SIDE_ON_ASPECT_SLACK : 0) &&
    (drawn || placement.ageMs >= SETTLE_MS) &&
    placement.closingMps <=
      PASSING_SPEED_MPS + (drawn ? PASSING_SPEED_SLACK_MPS : 0)
  );
};
