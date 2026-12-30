import type { Detection, IdentifiedDetection, NormalizedBox } from "@/types";
import { DEFAULT_TRACKER_CONFIG } from "./consts";
import type { BoxVelocity, Track, TrackerConfig, TrackerState } from "./types";

export * from "./consts";
export * from "./types";

/** Intersection-over-union of two normalized boxes; 0 when they do not overlap. */
export const iou = (a: NormalizedBox, b: NormalizedBox): number => {
  const overlapX = Math.max(
    0,
    Math.min(a.xmax, b.xmax) - Math.max(a.xmin, b.xmin),
  );
  const overlapY = Math.max(
    0,
    Math.min(a.ymax, b.ymax) - Math.max(a.ymin, b.ymin),
  );
  const intersection = overlapX * overlapY;
  const areaA = Math.max(0, a.xmax - a.xmin) * Math.max(0, a.ymax - a.ymin);
  const areaB = Math.max(0, b.xmax - b.xmin) * Math.max(0, b.ymax - b.ymin);
  const union = areaA + areaB - intersection;
  return union > 0 ? intersection / union : 0;
};

export const initialTrackerState = (): TrackerState => ({
  tracks: [],
});

const zeroVelocity = (): BoxVelocity => ({
  centerX: 0,
  centerY: 0,
  width: 0,
  height: 0,
});

/** A corner box as center plus size, the frame velocity is expressed in. */
const boxGeometry = (box: NormalizedBox) => ({
  centerX: (box.xmin + box.xmax) / 2,
  centerY: (box.ymin + box.ymax) / 2,
  width: box.xmax - box.xmin,
  height: box.ymax - box.ymin,
});

const measureVelocity = (
  from: NormalizedBox,
  to: NormalizedBox,
  elapsedMs: number,
): BoxVelocity => {
  const a = boxGeometry(from);
  const b = boxGeometry(to);
  return {
    centerX: (b.centerX - a.centerX) / elapsedMs,
    centerY: (b.centerY - a.centerY) / elapsedMs,
    width: (b.width - a.width) / elapsedMs,
    height: (b.height - a.height) / elapsedMs,
  };
};

/**
 * Where a track's box should be at `atMs`, extrapolating its velocity from
 * where it was last seen. Matching scores detections against this box rather
 * than the stale one: at the pacing cadence a vehicle with real relative speed
 * moves far enough between scans that its old box may not overlap its new one
 * at all. A box shrinking through extrapolation clamps at zero size (its IoU
 * with anything is then 0) rather than inverting.
 */
export const predictBox = (track: Track, atMs: number): NormalizedBox => {
  const elapsed = atMs - track.boxAt;
  const { centerX, centerY, width, height } = boxGeometry(track.box);
  const { velocity } = track;
  const predictedWidth = Math.max(0, width + velocity.width * elapsed);
  const predictedHeight = Math.max(0, height + velocity.height * elapsed);
  const predictedCenterX = centerX + velocity.centerX * elapsed;
  const predictedCenterY = centerY + velocity.centerY * elapsed;
  return {
    xmin: predictedCenterX - predictedWidth / 2,
    ymin: predictedCenterY - predictedHeight / 2,
    xmax: predictedCenterX + predictedWidth / 2,
    ymax: predictedCenterY + predictedHeight / 2,
  };
};

const area = (box: NormalizedBox): number =>
  Math.max(0, box.xmax - box.xmin) * Math.max(0, box.ymax - box.ymin);

const intersection = (a: NormalizedBox, b: NormalizedBox): number =>
  Math.max(0, Math.min(a.xmax, b.xmax) - Math.max(a.xmin, b.xmin)) *
  Math.max(0, Math.min(a.ymax, b.ymax) - Math.max(a.ymin, b.ymin));

/**
 * How much two boxes describe the same object, by overlap alone. `loose` is
 * for a pair where either box is cut off: a piece of a vehicle has little IoU
 * with the whole of it, so the share of the smaller box inside the larger
 * counts too.
 */
const overlapScore = (
  a: NormalizedBox,
  b: NormalizedBox,
  loose: boolean,
  config: TrackerConfig,
): number => {
  const overlap = iou(a, b);
  if (!loose) {
    return overlap;
  }
  const smaller = Math.min(area(a), area(b));
  const contained = smaller > 0 ? intersection(a, b) / smaller : 0;
  return Math.max(overlap, config.containmentScoreCeiling * contained);
};

/**
 * How well a detection fits a track: the stronger of two signals, overlap
 * with the track's predicted box and nearness to its center. Overlap is the
 * precise signal, but a second of displacement can leave the true match with
 * little or none, and an IoU of 0 cannot even rank the closer of two
 * candidates; nearness, scaled by box size, keeps the score informative
 * there. Taking the max keeps both in [0, 1] under one threshold.
 */
const pairScore = (
  predicted: NormalizedBox,
  detection: NormalizedBox,
  loose: boolean,
  config: TrackerConfig,
): number => {
  const overlap = overlapScore(predicted, detection, loose, config);
  const p = boxGeometry(predicted);
  const d = boxGeometry(detection);
  const distance = Math.hypot(d.centerX - p.centerX, d.centerY - p.centerY);
  const scale =
    (Math.hypot(p.width, p.height) + Math.hypot(d.width, d.height)) / 2;
  const reach = config.proximityRadiusDiagonals * scale;
  const proximity =
    reach > 0
      ? config.proximityScoreCeiling * Math.max(0, 1 - distance / reach)
      : 0;
  return Math.max(overlap, proximity);
};

/**
 * Whether a box is cut off by the square the scan read: one of its edges sits
 * on an edge of the region that is not also the edge of the frame. The object
 * carries on past it, so the box is neither its size nor its center.
 */
const isTruncated = (
  box: NormalizedBox,
  region: NormalizedBox | undefined,
  margin: number,
): boolean => {
  if (!region) {
    return false;
  }
  const mx = margin * (region.xmax - region.xmin);
  const my = margin * (region.ymax - region.ymin);
  return (
    (region.xmin > mx && box.xmin - region.xmin <= mx) ||
    (region.xmax < 1 - mx && region.xmax - box.xmax <= mx) ||
    (region.ymin > my && box.ymin - region.ymin <= my) ||
    (region.ymax < 1 - my && region.ymax - box.ymax <= my)
  );
};

/**
 * The score a candidate must beat to match a track unseen for `unseenMs`: the
 * full threshold within one floor-cadence scan, sliding linearly to the gate
 * floor by the pacing cap. The predicted box a candidate is scored against
 * gets less certain the longer it extrapolates, so a fixed gate rejects
 * exactly the matches a long gap still permits.
 */
const matchGateAt = (unseenMs: number, config: TrackerConfig): number => {
  const { matchThreshold, matchGateFloor, matchGateTightMs, matchGateLooseMs } =
    config;
  if (unseenMs <= matchGateTightMs) {
    return matchThreshold;
  }
  if (unseenMs >= matchGateLooseMs) {
    return matchGateFloor;
  }
  const progress =
    (unseenMs - matchGateTightMs) / (matchGateLooseMs - matchGateTightMs);
  return matchThreshold + (matchGateFloor - matchThreshold) * progress;
};

/**
 * Whether a scan of `region` read enough of `box` to have found what is in it.
 * A scan with no region read the whole frame.
 */
const covers = (
  region: NormalizedBox | undefined,
  box: NormalizedBox,
  share: number,
): boolean => {
  if (!region) {
    return true;
  }
  const whole = area(box);
  return whole > 0 && intersection(region, box) / whole >= share;
};

/**
 * Folds tracks that have come to describe one object into the oldest of them,
 * so its id survives. Scans read different squares of the frame, and the same
 * vehicle seen whole in one and cut off in another, or drifted to by a coasting
 * track, otherwise stands as two. The bar is the match threshold, the same one
 * that collapses duplicates inside a single scan.
 */
const mergeDuplicates = (
  tracks: Track[],
  config: TrackerConfig,
): { kept: Track[]; mergedInto: Map<string, Track> } => {
  const kept: Track[] = [];
  const mergedInto = new Map<string, Track>();
  for (const track of tracks) {
    const index = kept.findIndex(
      (elder) =>
        elder.label === track.label &&
        overlapScore(
          elder.box,
          track.box,
          elder.truncated || track.truncated,
          config,
        ) >= config.matchThreshold,
    );
    if (index < 0) {
      kept.push(track);
      continue;
    }
    const elder = kept[index];
    // The elder keeps its identity and takes whichever sighting says more: a
    // whole box over a cut-off one, then the fresher.
    const better =
      elder.truncated !== track.truncated
        ? elder.truncated
        : track.boxAt > elder.boxAt;
    const merged: Track = {
      ...(better ? track : elder),
      id: elder.id,
      color: elder.color,
      lastSeenAt: Math.max(elder.lastSeenAt, track.lastSeenAt),
      strongAt: Math.max(elder.strongAt, track.strongAt),
      missed: elder.missed && track.missed,
    };
    kept[index] = merged;
    mergedInto.set(track.id, merged);
  }
  return { kept, mergedInto };
};

/**
 * One frame of the coasting tracker: match this frame's detections to
 * same-class tracks by pair score, show every detection immediately, and coast
 * an unmatched track for up to `maxCoastMs` so its box does not flicker off
 * through a brief miss.
 * `identified` is the input detections in order, each carrying the id of the
 * track it matched or the fresh one it spawned; `tracks` adds the coasted set.
 *
 * `region` is the part of the frame this scan read, the whole of it when
 * absent. With the sweep or a second look most scans read only part of the
 * frame, and an unmatched track outside it was not looked for, so it is not
 * marked missed.
 *
 * `weak` is what the scan found under the confidence threshold. A track no
 * detection claimed may be matched to one of those instead, on overlap alone,
 * which keeps its id through a dip in the model's score. A weak sighting moves
 * the box but not the score or `strongAt`, and never starts a track.
 */
export const stepTracker = (
  state: TrackerState,
  detections: Detection[],
  config: TrackerConfig,
  atMs: number,
  region?: NormalizedBox,
  weak: Detection[] = [],
): {
  state: TrackerState;
  identified: IdentifiedDetection[];
  tracks: Track[];
} => {
  const { tracks } = state;
  const cut = detections.map((detection) =>
    isTruncated(detection.box, region, config.truncationMargin),
  );

  // Every viable track/detection pair, scored up front, then claimed from the
  // strongest pair down. Greedy-in-detection-order let an early detection take
  // a track a later detection fit better, and that misassignment gets more
  // likely as the scan gap grows and boxes drift apart between results.
  const candidates: Array<{
    trackIndex: number;
    detectionIndex: number;
    score: number;
  }> = [];
  const predicted = tracks.map((track) => predictBox(track, atMs));
  for (let t = 0; t < tracks.length; t += 1) {
    for (let d = 0; d < detections.length; d += 1) {
      // Same class only: identity means the same object still there, and an
      // object does not change class. A different-class box in the same place
      // is a new contact, not this one relabeled.
      if (tracks[t].label !== detections[d].label) {
        continue;
      }
      const score = pairScore(
        predicted[t],
        detections[d].box,
        cut[d] || tracks[t].truncated,
        config,
      );
      if (score >= matchGateAt(atMs - tracks[t].lastSeenAt, config)) {
        candidates.push({ trackIndex: t, detectionIndex: d, score });
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);

  const trackClaimed = new Array<boolean>(tracks.length).fill(false);
  const detectionClaimed = new Array<boolean>(detections.length).fill(false);
  /** What each matched track was matched to, and whether above the threshold. */
  const sightingByTrack = new Map<
    number,
    { detection: Detection; cut: boolean; strong: boolean }
  >();
  /** Index of the track each detection matched, aligned with `detections`. */
  const matchByDetection = new Array<number>(detections.length).fill(-1);
  for (const { trackIndex, detectionIndex } of candidates) {
    if (trackClaimed[trackIndex] || detectionClaimed[detectionIndex]) {
      continue;
    }
    trackClaimed[trackIndex] = true;
    detectionClaimed[detectionIndex] = true;
    matchByDetection[detectionIndex] = trackIndex;
    sightingByTrack.set(trackIndex, {
      detection: detections[detectionIndex],
      cut: cut[detectionIndex],
      strong: true,
    });
  }

  // Second pass, for the tracks nothing claimed: the weak sightings, on
  // overlap alone. Nearness is not enough here, since a faint box somewhere
  // close is not evidence the object is still there.
  const weakCandidates: Array<{
    trackIndex: number;
    weakIndex: number;
    cut: boolean;
    score: number;
  }> = [];
  for (let t = 0; t < tracks.length; t += 1) {
    if (trackClaimed[t]) {
      continue;
    }
    for (let w = 0; w < weak.length; w += 1) {
      if (tracks[t].label !== weak[w].label) {
        continue;
      }
      const weakCut = isTruncated(weak[w].box, region, config.truncationMargin);
      const score = overlapScore(
        predicted[t],
        weak[w].box,
        weakCut || tracks[t].truncated,
        config,
      );
      if (score >= config.matchThreshold) {
        weakCandidates.push({
          trackIndex: t,
          weakIndex: w,
          cut: weakCut,
          score,
        });
      }
    }
  }
  weakCandidates.sort((a, b) => b.score - a.score);
  const weakClaimed = new Array<boolean>(weak.length).fill(false);
  for (const { trackIndex, weakIndex, cut: weakCut } of weakCandidates) {
    if (trackClaimed[trackIndex] || weakClaimed[weakIndex]) {
      continue;
    }
    trackClaimed[trackIndex] = true;
    weakClaimed[weakIndex] = true;
    sightingByTrack.set(trackIndex, {
      detection: weak[weakIndex],
      cut: weakCut,
      strong: false,
    });
  }

  const nextTracks: Track[] = [];
  for (let i = 0; i < tracks.length; i += 1) {
    const track = tracks[i];
    const sighting = sightingByTrack.get(i);
    if (sighting) {
      const { detection } = sighting;
      const seen: Track = sighting.strong
        ? {
            ...track,
            // Ease toward the new score, so model jitter does not whipsaw the
            // readouts. Matching is class-gated, so the blend never crosses
            // classes.
            score:
              track.score +
              (detection.score - track.score) * config.scoreSmoothingAlpha,
            // The latest sighting's word, not the birth one: a vehicle seen as
            // a car and then a truck should read as what the model says now.
            rawLabel: detection.rawLabel,
            lastSeenAt: atMs,
            strongAt: atMs,
            missed: false,
          }
        : { ...track, lastSeenAt: atMs, missed: false };
      if (!sighting.cut) {
        const elapsed = atMs - track.velocityFrom.at;
        // A whole box after a cut-off one has nothing sound to measure from.
        const measured =
          !track.truncated && elapsed >= config.velocityBaselineMs;
        nextTracks.push({
          ...seen,
          box: detection.box,
          boxAt: atMs,
          truncated: false,
          velocity: track.truncated
            ? zeroVelocity()
            : measured
              ? measureVelocity(track.velocityFrom.box, detection.box, elapsed)
              : track.velocity,
          velocityFrom:
            track.truncated || measured
              ? { box: detection.box, at: atMs }
              : track.velocityFrom,
        });
      } else if (
        track.truncated ||
        atMs - track.boxAt > config.truncatedTrustMs
      ) {
        // Nothing better to go on than the piece this scan saw.
        nextTracks.push({
          ...seen,
          box: detection.box,
          boxAt: atMs,
          truncated: true,
          velocity: zeroVelocity(),
          velocityFrom: { box: detection.box, at: atMs },
        });
      } else {
        // Still there, but the whole box in hand says more than this piece.
        nextTracks.push(seen);
      }
    } else if (atMs - track.lastSeenAt <= config.maxCoastMs) {
      // Coasting: keep the stale box and score. There is no detection this
      // frame to refresh either from.
      nextTracks.push(
        track.missed || !covers(region, track.box, config.coveredShare)
          ? track
          : { ...track, missed: true },
      );
    }
    // Past the coast budget: dropped.
  }

  const identified: IdentifiedDetection[] = [];
  for (let i = 0; i < detections.length; i += 1) {
    const detection = detections[i];
    const matched = matchByDetection[i];
    if (matched >= 0) {
      // The raw score, not the track's eased one: identity is the only
      // enrichment here, and smoothing stays a presentation concern.
      const { id, color } = tracks[matched];
      identified.push({ ...detection, id, color });
      continue;
    }
    const id = config.mintId();
    const color = config.mintColor(id);
    identified.push({ ...detection, id, color });
    nextTracks.push({
      id,
      color,
      label: detection.label,
      score: detection.score,
      box: detection.box,
      boxAt: atMs,
      truncated: cut[i],
      rawLabel: detection.rawLabel,
      lastSeenAt: atMs,
      strongAt: atMs,
      velocity: zeroVelocity(),
      velocityFrom: { box: detection.box, at: atMs },
      missed: false,
    });
  }

  const { kept, mergedInto } = mergeDuplicates(nextTracks, config);
  return {
    state: { tracks: kept },
    identified: identified.map((detection) => {
      const survivor = mergedInto.get(detection.id);
      return survivor
        ? { ...detection, id: survivor.id, color: survivor.color }
        : detection;
    }),
    tracks: kept,
  };
};

/**
 * The tracks still standing at `atMs`: every one no scan has looked for and
 * failed to find, plus a missed one for `holdMs` after its last sighting. The
 * meter and the contact card want the full coasted set; a consumer drawing
 * where something stands right now wants this one. The hold is what keeps one
 * dropped frame from a fast detector blinking the object off, and at a slow
 * cadence it has always run out by the first miss.
 */
export const tracksStanding = (
  tracks: Track[],
  atMs: number,
  holdMs: number,
): Track[] =>
  tracks.filter((track) => !track.missed || atMs - track.lastSeenAt <= holdMs);

/**
 * The tracks that may drive the meter and the alert at `atMs`: the ones a
 * detection over the confidence threshold has matched within the coast budget.
 * A track held only by weak sightings stays in the set for its identity, and
 * is left out here so that a score under the threshold never holds an alert.
 */
export const tracksAlerting = (
  tracks: Track[],
  atMs: number,
  config: TrackerConfig = DEFAULT_TRACKER_CONFIG,
): Track[] =>
  tracks.filter((track) => atMs - track.strongAt <= config.maxCoastMs);

/**
 * Stateful wrapper holding tracker state across frames. `update` returns the
 * frame's detections with their assigned ids, and the tracks to render (this
 * frame's plus any coasting), each keeping its id for as long as it lives.
 */
export const createDetectionTracker = (
  config: TrackerConfig = DEFAULT_TRACKER_CONFIG,
) => {
  let state = initialTrackerState();
  return {
    update: (
      detections: Detection[],
      atMs: number,
      region?: NormalizedBox,
      weak?: Detection[],
    ): { identified: IdentifiedDetection[]; tracks: Track[] } => {
      const result = stepTracker(state, detections, config, atMs, region, weak);
      state = result.state;
      return { identified: result.identified, tracks: result.tracks };
    },
  };
};
