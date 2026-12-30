import type { HeightPrior, PlacedKind } from "./types";

/** Lowest horizontal field of view the scene view accepts, in degrees. */
export const SCENE_FOV_DEG_MIN = 50;

/** Highest horizontal field of view the scene view accepts, in degrees. */
export const SCENE_FOV_DEG_MAX = 90;

/**
 * Default full-frame horizontal field of view in degrees: a typical phone
 * main camera held in landscape.
 */
export const SCENE_FOV_DEG_DEFAULT = 68;

/** Nearest depth a placement may take, in meters along the camera axis. */
export const MIN_PLACEMENT_M = 2;

/** Farthest depth a placement may take, in meters along the camera axis. */
export const MAX_PLACEMENT_M = 150;

/**
 * Height priors in match order: the first entry any of whose terms appears in
 * the lowercased label wins. Ordering is load-bearing. Police terms come
 * before car so "police car" resolves to police, and car sits last because
 * its terms are the broadest and would otherwise swallow more specific kinds.
 */
export const HEIGHT_PRIORS: readonly HeightPrior[] = [
  {
    kind: "police",
    terms: ["police", "sheriff", "patrol", "trooper", "interceptor", "cruiser"],
    heightM: 1.85,
    elevationM: 0,
  },
  {
    kind: "bus",
    terms: ["bus"],
    heightM: 3.1,
    elevationM: 0,
  },
  {
    // Worst prior of the set: the class spans pickups to semis.
    kind: "truck",
    terms: ["truck", "lorry", "pickup", "semi"],
    heightM: 2.5,
    elevationM: 0,
  },
  {
    kind: "motorcycle",
    terms: ["motorcycle", "motorbike", "scooter"],
    heightM: 1.3,
    elevationM: 0,
  },
  {
    kind: "bicycle",
    terms: ["bicycle", "bike"],
    heightM: 1.1,
    elevationM: 0,
  },
  {
    kind: "person",
    terms: ["person", "pedestrian", "cyclist"],
    heightM: 1.7,
    elevationM: 0,
  },
  {
    kind: "trafficLight",
    terms: ["traffic light", "traffic-light", "traffic signal", "stoplight"],
    heightM: 1.05,
    elevationM: 4.5,
  },
  {
    // 1.55 splits sedans and SUVs since the class mixes both.
    kind: "car",
    terms: ["car", "sedan", "suv", "van", "taxi", "vehicle"],
    heightM: 1.55,
    elevationM: 0,
  },
];

/**
 * Farthest an object may be to be drawn, in meters. Range is read off the
 * height of a box, and past here a car is under twenty pixels tall in the
 * model's 512-pixel picture: one pixel of error is several meters, and what
 * the detector reports at that size is as often a shape in the distance as
 * traffic worth drawing.
 */
export const DRAW_RANGE_M = 60;

/**
 * How much farther something already drawn may get before it is taken away, in
 * meters, so an object hovering at the limit does not blink.
 */
export const DRAW_RANGE_SLACK_M = 10;

/**
 * Half the width of the corridor ahead that a vehicle has to be in to be
 * drawn, in meters at the camera. About two lanes either side of the one the
 * car is in. There is no road detection behind this: it is where a road
 * usually is, which is enough to leave out a parking lot beside it.
 */
export const CORRIDOR_HALF_WIDTH_M = 7;

/**
 * How much the corridor widens per meter of depth, each side. A road ahead
 * bends, and a vehicle's sideways position is less sure the farther it is.
 */
export const CORRIDOR_SPREAD = 0.08;

/** How much wider the corridor is for a vehicle already drawn, in meters. */
export const CORRIDOR_SLACK_M = 2;

/**
 * Kinds the corridor applies to: ordinary traffic. A patrol car is drawn
 * wherever it is, since one parked on the shoulder or waiting on a cross
 * street is what the app is for, and people and signals belong beside the
 * road.
 */
export const CORRIDOR_KINDS: readonly PlacedKind[] = [
  "car",
  "truck",
  "bus",
  "motorcycle",
  "bicycle",
];
