import type { NormalizedBox, RawDetection } from "@/types";
import {
  AUDIT_THRESHOLD,
  CORNER_TOLERANCE_PX,
  PAIR_MIN_IOU,
  SCORE_TOLERANCE,
  TOP_SCORE_COUNT,
} from "./consts";
import type {
  FrameComparison,
  MatchSummary,
  PathOutput,
  SetComparison,
} from "./types";

export * from "./consts";
export * from "./types";

const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x));

const iou = (a: NormalizedBox, b: NormalizedBox): number => {
  const width = Math.min(a.xmax, b.xmax) - Math.max(a.xmin, b.xmin);
  const height = Math.min(a.ymax, b.ymax) - Math.max(a.ymin, b.ymin);
  if (width <= 0 || height <= 0) {
    return 0;
  }
  const intersection = width * height;
  const union =
    (a.xmax - a.xmin) * (a.ymax - a.ymin) +
    (b.xmax - b.xmin) * (b.ymax - b.ymin) -
    intersection;
  return union > 0 ? intersection / union : 0;
};

/** Largest corner difference between two boxes, in pixels of the model input. */
const cornerDiffPx = (
  a: NormalizedBox,
  b: NormalizedBox,
  inputSize: number,
): number =>
  inputSize *
  Math.max(
    Math.abs(a.xmin - b.xmin),
    Math.abs(a.ymin - b.ymin),
    Math.abs(a.xmax - b.xmax),
    Math.abs(a.ymax - b.ymax),
  );

/**
 * Pair detections across two paths, best overlap first, each used at most once.
 * Only same-label boxes pair, so a detection whose class changed shows up as
 * unmatched on both sides instead of passing as a match.
 */
export const pairDetections = (
  a: readonly RawDetection[],
  b: readonly RawDetection[],
): { ia: number; ib: number }[] => {
  const candidates: { ia: number; ib: number; overlap: number }[] = [];
  a.forEach((detA, ia) => {
    b.forEach((detB, ib) => {
      if (detA.label !== detB.label) {
        return;
      }
      const overlap = iou(detA.box, detB.box);
      if (overlap >= PAIR_MIN_IOU) {
        candidates.push({ ia, ib, overlap });
      }
    });
  });
  candidates.sort((x, y) => y.overlap - x.overlap);
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  const pairs: { ia: number; ib: number }[] = [];
  for (const { ia, ib } of candidates) {
    if (usedA.has(ia) || usedB.has(ib)) {
      continue;
    }
    usedA.add(ia);
    usedB.add(ib);
    pairs.push({ ia, ib });
  }
  return pairs;
};

const compareSets = (
  a: readonly RawDetection[],
  b: readonly RawDetection[],
  inputSize: number,
): SetComparison => {
  const pairs = pairDetections(a, b);
  let maxScoreDiff = 0;
  let maxCornerPx = 0;
  for (const { ia, ib } of pairs) {
    maxScoreDiff = Math.max(maxScoreDiff, Math.abs(a[ia].score - b[ib].score));
    maxCornerPx = Math.max(
      maxCornerPx,
      cornerDiffPx(a[ia].box, b[ib].box, inputSize),
    );
  }
  return {
    countA: a.length,
    countB: b.length,
    matched: pairs.length,
    unmatchedA: a.length - pairs.length,
    unmatchedB: b.length - pairs.length,
    maxScoreDiff,
    maxCornerPx,
  };
};

const maxAbsDiff = (
  a: Float32Array,
  b: Float32Array,
  map: (value: number) => number,
): number => {
  // Different lengths mean different heads; no slot-wise answer exists.
  if (a.length !== b.length) {
    return Number.POSITIVE_INFINITY;
  }
  let max = 0;
  for (let i = 0; i < a.length; i += 1) {
    const diff = Math.abs(map(a[i]) - map(b[i]));
    // NaN on one side only is as different as two values get.
    if (Number.isNaN(diff)) {
      if (Number.isNaN(a[i]) !== Number.isNaN(b[i])) {
        return Number.POSITIVE_INFINITY;
      }
      continue;
    }
    max = Math.max(max, diff);
  }
  return max;
};

const topScores = (all: readonly RawDetection[]): number[] =>
  all
    .map((detection) => detection.score)
    .sort((x, y) => y - x)
    .slice(0, TOP_SCORE_COUNT);

/**
 * Compare what two paths made of one frame.
 *
 * The rule: every detection that clears the app's threshold on either side needs
 * a partner on the other side with the same label, a score within
 * SCORE_TOLERANCE and corners within CORNER_TOLERANCE_PX. The partner is looked
 * for among everything above the audit threshold, not only above the app's, so
 * a detection at 0.655 against 0.648 passes (it straddles the line by less than
 * the tolerance) while one at 0.80 against nothing fails.
 */
export const compareFrame = (
  a: PathOutput,
  b: PathOutput,
  {
    threshold,
    inputSize,
  }: {
    threshold: number;
    inputSize: number;
  },
): FrameComparison => {
  const above = (all: readonly RawDetection[], floor: number) =>
    all.filter((detection) => detection.score >= floor);
  const auditA = above(a.all, AUDIT_THRESHOLD);
  const auditB = above(b.all, AUDIT_THRESHOLD);
  const pairs = pairDetections(auditA, auditB);
  const partnerOfA = new Map(pairs.map(({ ia, ib }) => [ia, ib]));
  const partnerOfB = new Map(pairs.map(({ ia, ib }) => [ib, ia]));

  const reasons: string[] = [];
  let severity = 0;
  const judge = (
    own: readonly RawDetection[],
    other: readonly RawDetection[],
    partners: Map<number, number>,
    side: string,
    alreadyJudged: ReadonlySet<number>,
  ) => {
    own.forEach((detection, index) => {
      if (detection.score < threshold || alreadyJudged.has(index)) {
        return;
      }
      const partnerIndex = partners.get(index);
      if (partnerIndex === undefined) {
        severity = Math.max(severity, detection.score / SCORE_TOLERANCE);
        reasons.push(
          `${side} found ${detection.label} at ${detection.score.toFixed(3)} with nothing to pair it with`,
        );
        return;
      }
      const partner = other[partnerIndex];
      const scoreDiff = Math.abs(detection.score - partner.score);
      const cornerPx = cornerDiffPx(detection.box, partner.box, inputSize);
      severity = Math.max(
        severity,
        scoreDiff / SCORE_TOLERANCE,
        cornerPx / CORNER_TOLERANCE_PX,
      );
      if (scoreDiff > SCORE_TOLERANCE) {
        reasons.push(
          `${detection.label} scored ${detection.score.toFixed(3)} on ${side} and ${partner.score.toFixed(3)} on the other`,
        );
      }
      if (cornerPx > CORNER_TOLERANCE_PX) {
        reasons.push(
          `${detection.label} box moved ${cornerPx.toFixed(2)} px between paths`,
        );
      }
    });
  };
  judge(auditA, auditB, partnerOfA, "baseline", new Set());
  // A pair the first pass already judged would only be reported twice.
  const judgedFromA = new Set(
    pairs.filter(({ ia }) => auditA[ia].score >= threshold).map(({ ib }) => ib),
  );
  judge(auditB, auditA, partnerOfB, "candidate", judgedFromA);

  const top = { a: topScores(a.all), b: topScores(b.all) };
  return {
    app: compareSets(
      above(a.all, threshold),
      above(b.all, threshold),
      inputSize,
    ),
    audit: compareSets(auditA, auditB, inputSize),
    raw: {
      detsMaxAbs: maxAbsDiff(a.dets, b.dets, (value) => value),
      scoresMaxAbs: maxAbsDiff(a.labels, b.labels, sigmoid),
    },
    top: {
      ...top,
      maxDiff: top.a.reduce(
        (max, score, rank) =>
          Math.max(max, Math.abs(score - (top.b[rank] ?? 0))),
        Math.abs(top.a.length - top.b.length),
      ),
    },
    ok: reasons.length === 0,
    reasons,
    severity,
  };
};

/** Fold per-frame comparisons into one verdict, keeping the worst frame. */
export const summarizeMatch = (
  frames: readonly FrameComparison[],
): MatchSummary => {
  let worstFrame = -1;
  frames.forEach((frame, index) => {
    if (worstFrame < 0 || frame.severity > frames[worstFrame].severity) {
      worstFrame = index;
    }
  });
  const failedFrames = frames.filter((frame) => !frame.ok).length;
  const max = (pick: (frame: FrameComparison) => number) =>
    frames.reduce((value, frame) => Math.max(value, pick(frame)), 0);
  return {
    // No frames compared is not evidence of a match.
    verdict: frames.length > 0 && failedFrames === 0 ? "MATCH" : "MISMATCH",
    frames: frames.length,
    failedFrames,
    detectionsCompared: frames.reduce(
      (sum, frame) => sum + Math.max(frame.app.countA, frame.app.countB),
      0,
    ),
    maxScoreDiff: max((frame) => frame.app.maxScoreDiff),
    maxCornerPx: max((frame) => frame.app.maxCornerPx),
    maxTopScoreDiff: max((frame) => frame.top.maxDiff),
    worstFrame,
    worst: worstFrame >= 0 ? frames[worstFrame] : undefined,
  };
};
