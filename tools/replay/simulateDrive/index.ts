import {
  buildHudModel,
  CONFIDENCE_THRESHOLD,
  enrichDetections,
  scanRegionBox,
} from "@/lib/detection";
import { pacingDelay, SCENE_GATE_MAX_SKIP_MS } from "@/lib/detectionEngine";
import { createDetectionTracker } from "@/lib/detectionTracker";
import { hudSignal } from "@/lib/radarSignal";
import {
  CANDIDATE_FLOOR,
  fixedView,
  initialPlannerState,
  observeScan,
  observeSkip,
  planView,
} from "@/lib/scanPlanner";
import type { ScanViewKind } from "@/lib/scanPlanner";
import { compareScenes, sceneSignature } from "@/lib/sceneChange";
import type { SceneSignature } from "@/lib/sceneChange";
import { INPUT_SIZE, ZOOM_OFF } from "@/workers/detection/consts";
import { mapCropBoxToFrame } from "@/workers/detection/inference";
import { MS_PER_SEC } from "./consts";
import type {
  DeviceProfile,
  DriveSimulation,
  InferFrame,
  ReplayArm,
  ScanFrame,
  TimelineEntry,
} from "./types";

export * from "./consts";
export * from "./types";

/** The model input as the ImageData the app's pure modules take. */
export const inputImageData = (
  rgba512: Uint8ClampedArray<ArrayBuffer>,
): ImageData => ({
  data: rgba512,
  width: INPUT_SIZE,
  height: INPUT_SIZE,
  colorSpace: "srgb",
});

/** The last frame of one view kind the model ran on, and when its result landed. */
type GateBaseline = { signature: SceneSignature; ranAtMs: number };

/**
 * Replay one clip through the app's own scan pipeline on a virtual clock: one
 * frame in flight, a result `roundTripMs` after its capture, and the next
 * capture `pacingDelay` after that. Nothing here waits in real time, so the
 * model may be as slow as it likes without moving a result.
 */
export const simulateDrive = async ({
  durationSec,
  arm,
  device,
  threshold = CONFIDENCE_THRESHOLD,
  scan,
  infer,
}: {
  durationSec: number;
  arm: ReplayArm;
  device: DeviceProfile;
  threshold?: number;
  scan: ScanFrame;
  infer: InferFrame;
}): Promise<DriveSimulation> => {
  const durationMs = durationSec * MS_PER_SEC;
  // Weak sightings are decoded only where something reads them.
  const floor = arm.longRange
    ? Math.min(threshold, CANDIDATE_FLOOR)
    : threshold;
  const tracker = createDetectionTracker();
  const gate = new Map<ScanViewKind, GateBaseline>();
  const timeline: TimelineEntry[] = [];
  let planner = initialPlannerState();
  let signal = 0;
  let modelRuns = 0;
  let skips = 0;
  let capturedAtMs = 0;

  while (capturedAtMs < durationMs) {
    const view = arm.longRange
      ? planView(planner, arm.stream)
      : fixedView(ZOOM_OFF);
    const { rgba512 } = await scan(view, capturedAtMs / MS_PER_SEC);
    const signature = sceneSignature(inputImageData(rgba512));
    const baseline = gate.get(view.kind);
    // A look is aimed at a spot, so two of them are not the same picture.
    const ran =
      view.kind === "look" ||
      baseline === undefined ||
      capturedAtMs - baseline.ranAtMs >= SCENE_GATE_MAX_SKIP_MS ||
      compareScenes(baseline.signature, signature).changed;
    const roundTripMs = ran ? device.roundTripMs : device.skipRoundTripMs;
    const landedAtMs = capturedAtMs + roundTripMs;
    // A reply after the clip ends is one the drive never saw.
    if (landedAtMs > durationMs) {
      break;
    }

    let topScore = 0;
    if (ran) {
      const raw = await infer(rgba512, floor);
      const { width, height } = arm.stream;
      const inFrame = raw.map((detection) => ({
        ...detection,
        box: mapCropBoxToFrame(
          detection.box,
          width,
          height,
          view.zoom,
          view.center,
        ),
      }));
      const sightings = enrichDetections(
        inFrame,
        floor,
        scanRegionBox(arm.stream, view.zoom, view.center),
      );
      // Only what clears the real threshold reaches the tracker and the meter.
      const confirmed = sightings.filter((d) => d.score >= threshold);
      const { tracks } = tracker.update(confirmed, landedAtMs);
      signal = hudSignal(buildHudModel(tracks), threshold);
      topScore = sightings.reduce((top, d) => Math.max(top, d.score), 0);
      if (arm.longRange) {
        planner = observeScan(
          planner,
          view,
          arm.stream,
          sightings,
          threshold,
          landedAtMs,
        );
      }
      gate.set(view.kind, { signature, ranAtMs: landedAtMs });
      modelRuns += 1;
    } else {
      // A skip publishes nothing, so the meter holds what it showed.
      planner = observeSkip(planner, view);
      skips += 1;
    }

    timeline.push({
      atSec: landedAtMs / MS_PER_SEC,
      capturedAtSec: capturedAtMs / MS_PER_SEC,
      view,
      ran,
      signal,
      topScore,
    });
    capturedAtMs = landedAtMs + pacingDelay(roundTripMs).delayMs;
  }

  const busyMs = modelRuns * device.roundTripMs;
  return {
    durationSec,
    timeline,
    modelRuns,
    skips,
    busyMs,
    busyShare: durationMs > 0 ? busyMs / durationMs : 0,
  };
};
