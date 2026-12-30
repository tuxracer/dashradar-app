import type { IdentifiedDetection, NormalizedBox } from "@/types";

/**
 * Per-millisecond motion of a track's box, measured between its last two
 * sightings. Per elapsed time, never per result: scans arrive anywhere from
 * one to five seconds apart, so a per-result delta would predict a different
 * physical speed at every pacing rate.
 */
export type BoxVelocity = {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
};

/** A detection tracked across frames, with anti-flicker bookkeeping. */
export type Track = IdentifiedDetection & {
  /** Result timestamp (performance.now() ms) a detection last matched this
   * track, which is what its coasting budget is measured from. */
  lastSeenAt: number;
  /**
   * Result timestamp of the last sighting that cleared the confidence
   * threshold. `lastSeenAt` also moves on a weak sighting, which keeps the
   * track's identity alive but is no grounds for an alert.
   */
  strongAt: number;
  /** When `box` was last taken from a detection, which prediction runs from. */
  boxAt: number;
  /**
   * Whether `box` is only the part of the object one scan's square could see.
   * Such a box is the wrong size and in the wrong place, so it is matched more
   * loosely and replaced by the first whole one.
   */
  truncated: boolean;
  /** Box motion, measured over at least `velocityBaselineMs`; zero until then. */
  velocity: BoxVelocity;
  /** The whole box and time the next velocity measurement runs from. */
  velocityFrom: { box: NormalizedBox; at: number };
  /**
   * Whether a scan that read where this track stands has failed to find it
   * since its last match. A scan of another part of the frame says nothing
   * about it, so it leaves this alone.
   */
  missed: boolean;
};

/** All tracks currently held. */
export type TrackerState = {
  tracks: Track[];
};

export type TrackerConfig = {
  /** Minimum pair score (see `pairScore`) for a detection to match a track. */
  matchThreshold: number;
  /**
   * Score a detection earns sitting exactly on a track's predicted center
   * with no overlap evidence, in (0, 1]. Kept below 1 so real overlap always
   * outranks bare nearness; kept above the match threshold so nearness alone
   * can carry a match once displacement has killed the overlap.
   */
  proximityScoreCeiling: number;
  /**
   * Center distance at which nearness stops scoring, in average box
   * diagonals. Size-relative on purpose: a one-box-width miss is a rounding
   * error on a close vehicle and a different object on a distant one.
   */
  proximityRadiusDiagonals: number;
  /** What the match threshold relaxes to for a track unseen the longest. */
  matchGateFloor: number;
  /** Unseen-for duration at or under which the full threshold applies. */
  matchGateTightMs: number;
  /** Unseen-for duration at which the relaxing gate reaches its floor. */
  matchGateLooseMs: number;
  /**
   * Score of a cut-off box lying wholly inside the box it is compared with.
   * Below 1 so real overlap outranks it, and above the match threshold so a
   * piece of a vehicle still matches the vehicle.
   */
  containmentScoreCeiling: number;
  /**
   * How near a scan region's edge a box's edge must be, as a fraction of the
   * region's side, to count as cut off by it.
   */
  truncationMargin: number;
  /**
   * How long a track seen only cut off keeps the last whole box it had. Past
   * this the cut-off box is better than a stale one.
   */
  truncatedTrustMs: number;
  /**
   * Shortest span a velocity is measured over. Box jitter divided by a 20 ms
   * scan gap is not a speed, and extrapolating it through a coast throws the
   * prediction off the object.
   */
  velocityBaselineMs: number;
  /**
   * Share of a track's box a scan's region must hold for a failure to find it
   * there to count as a miss. A vehicle cut off by the region's edge is one the
   * model may fairly not report.
   */
  coveredShare: number;
  /** Elapsed ms since a track's last match it may coast before being dropped. */
  maxCoastMs: number;
  /**
   * Blend weight for a matched detection's score, in (0, 1]. Each match moves
   * the track's score this fraction of the way toward the new raw score, so
   * frame-to-frame model jitter averages out instead of passing through. 1
   * disables smoothing (adopt the raw score outright).
   */
  scoreSmoothingAlpha: number;
  /** Mints the id a brand-new track is born with. */
  mintId: () => string;
  /** Mints a new track's color from its just-minted id. */
  mintColor: (id: string) => string;
};
