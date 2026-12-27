import { MATCH_THRESHOLD } from "@/lib/detectionTracker";

/**
 * Detections below this score are discarded. Set by hand below the 0.85 the
 * shipping checkpoint's release notes recommend, to catch small and distant
 * vehicles that score in between. The release measured a false positive
 * above this cut, so expect more false alarms than at 0.85. On the developer
 * slider's grid so turning Developer options on cannot move it.
 *
 * It does not survive a checkpoint change. Every release recalibrates its own
 * score distribution, so a swap means moving this to the new recommended
 * threshold.
 */
export const CONFIDENCE_THRESHOLD = 0.6;

/**
 * Weakest score that counts as a faint sighting: something the model half
 * sees, short of a detection. No score is ever exactly zero, so "anything at
 * all" needs a floor. Only the idle word's brightness reads it. The bottom of
 * the confidence slider's grid.
 */
export const FAINT_THRESHOLD = 0.1;

/**
 * Raw labels folded into one surfaced class, keyed lowercase. The model
 * flickers between "car" and "truck" on a single vehicle, and a label change
 * is an identity change to the class-gated tracker, so every flicker minted a
 * fresh id for a vehicle that never moved. Folding at enrichment means nothing
 * downstream ever sees the raw pair: the id survives the flicker, and all
 * class-based logic reads the normalized name.
 */
export const NORMALIZED_CLASSES: Readonly<Record<string, string>> = {
  car: "vehicle",
  truck: "vehicle",
};

/**
 * Minimum IoU at which two same-class boxes in one frame count as one object.
 * Exactly the tracker's tight-gate match floor, and the equality is
 * load-bearing: a duplicate that survives dedupe but overlaps above that
 * floor spawns a parallel track the next frames alternate between, flipping
 * the object's id and color. The tracker's looser acceptance routes (the
 * nearness term, the gate relaxed by a long coast) are deliberately not
 * mirrored here: within a single frame there is no displacement to excuse a
 * near miss, and collapsing adjacent boxes would erase a real second vehicle.
 */
export const DUPLICATE_IOU_THRESHOLD = MATCH_THRESHOLD;

/**
 * Own-hood geometry, all fractions of the scanned region (never the full
 * frame: on a landscape frame the model sees only the centered square, so a
 * hood spanning everything it can see is nowhere near full-frame width).
 * A box is the camera car's own hood when it clears all three: at least this
 * share of the region's width ...
 */
export const OWN_HOOD_MIN_WIDTH = 0.8;
/** ... no taller than this share of the region's height ... */
export const OWN_HOOD_MAX_HEIGHT = 0.4;
/**
 * ... and pinned to the region's bottom edge, within this slack for box
 * jitter. The hood always runs off the bottom of the frame, which is what
 * separates it from a wide vehicle ahead standing on visible road.
 */
export const OWN_HOOD_MAX_BOTTOM_GAP = 0.05;
