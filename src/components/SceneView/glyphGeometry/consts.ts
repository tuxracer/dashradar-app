import type { Cabin, Station } from "./types";

/**
 * Body color of a car whose identity color is unknown. Dark, since at night a
 * car is read by its lamps and by what the headlights pick out of it.
 */
export const CAR_PAINT_COLOR = "#5a6072";

/** The dark half of the black-and-white police livery. */
export const POLICE_BODY_COLOR = "#15161d";

/** The white half of the police livery: doors, pillars and roof. */
export const POLICE_PANEL_COLOR = "#e9e8f2";

/** Body color of trucks and buses, which carry no identity color. */
export const HEAVY_BODY_COLOR = "#5a6072";

/** A truck's cargo box, lighter than its cab so the two read as separate. */
export const CARGO_COLOR = "#8e92a3";

export const GLASS_COLOR = "#0a0c14";

export const TIRE_COLOR = "#0b0b0f";

export const HUB_COLOR = "#565a68";

/** Frames, chassis rails, housings: structure that should recede. */
export const TRIM_COLOR = "#1a1b23";

/**
 * People and riders, in the HUD's amber: the most vulnerable thing on the road
 * is the one color in the scene that is not a vehicle's.
 */
export const PERSON_COLOR = "#f2a637";

export const TAIL_LAMP_COLOR = "#ff3526";

export const HEAD_LAMP_COLOR = "#fff4d6";

/** Red half of the lightbar while lit. */
export const LIGHTBAR_RED = "#ff3b30";

/** Blue half of the lightbar while lit, pushed toward cyan to hold on black. */
export const LIGHTBAR_BLUE = "#3d78ff";

/**
 * The halves between flashes: dark enough to read as unlit, still recognizably
 * red and blue, so a bar too far away to resolve the strobe keeps both ends.
 */
export const LIGHTBAR_RED_DIM = "#6b201b";

/** The blue half between flashes (see LIGHTBAR_RED_DIM). */
export const LIGHTBAR_BLUE_DIM = "#1b2f6b";

/** A signal head's three lamps, top to bottom. */
export const SIGNAL_LAMP_COLORS: readonly [string, string, string] = [
  "#ff5a3c",
  "#ffb340",
  "#4ade40",
];

/** Sides round a wheel: enough that a tire reads round at arm's length. */
export const WHEEL_SEGMENTS = 20;

/** A sedan's body, nose to tail. */
export const SEDAN_STATIONS: readonly Station[] = [
  { z: -0.5, w: 0.8, top: 0.4, bottom: 0.22, bevelM: 0.05 },
  { z: -0.465, w: 0.94, top: 0.47, bottom: 0.15 },
  { z: -0.3, w: 1, top: 0.535, bottom: 0.13 },
  { z: -0.14, w: 1, top: 0.585, bottom: 0.13 },
  { z: 0.3, w: 1, top: 0.6, bottom: 0.13 },
  { z: 0.46, w: 0.96, top: 0.59, bottom: 0.15 },
  { z: 0.5, w: 0.86, top: 0.53, bottom: 0.24, bevelM: 0.05 },
];

export const SEDAN_CABIN: Cabin = {
  z: [-0.16, 0, 0.2, 0.39],
  belt: 0.59,
  widths: [0.86, 0.64],
};

/**
 * An SUV's body, split at the front and rear of the doors so the police livery
 * can paint them white.
 */
export const SUV_STATIONS: readonly Station[] = [
  { z: -0.5, w: 0.84, top: 0.42, bottom: 0.24, bevelM: 0.05 },
  { z: -0.465, w: 0.96, top: 0.5, bottom: 0.17 },
  { z: -0.3, w: 1, top: 0.545, bottom: 0.15 },
  { z: -0.17, w: 1, top: 0.57, bottom: 0.15, split: true },
  { z: 0.27, w: 1, top: 0.58, bottom: 0.15, split: true },
  { z: 0.47, w: 0.98, top: 0.58, bottom: 0.17 },
  { z: 0.5, w: 0.92, top: 0.56, bottom: 0.25, bevelM: 0.05 },
];

export const SUV_CABIN: Cabin = {
  z: [-0.17, -0.04, 0.41, 0.485],
  belt: 0.57,
  widths: [0.89, 0.74],
};

/** A box truck's cab, which ends where the cargo box begins. */
export const TRUCK_CAB_STATIONS: readonly Station[] = [
  { z: -0.5, w: 0.88, top: 0.33, bottom: 0.16, bevelM: 0.05 },
  { z: -0.47, w: 0.97, top: 0.4, bottom: 0.12 },
  { z: -0.36, w: 1, top: 0.43, bottom: 0.12 },
  { z: -0.16, w: 1, top: 0.43, bottom: 0.12 },
];

export const TRUCK_CABIN: Cabin = {
  z: [-0.365, -0.3, -0.17, -0.165],
  belt: 0.43,
  widths: [0.9, 0.84],
};

/** How tall a truck's cab is as a fraction of the whole truck. */
export const TRUCK_CAB_HEIGHT = 0.74;

const busStation = (
  z: number,
  w: number,
  top: number,
  bottom: number,
): Station => ({ z, w, top, bottom, shoulder: 0.3, tuck: 0.985, bevelM: 0.14 });

/** A bus: a long box with its ends and roof edges knocked off. */
export const BUS_STATIONS: readonly Station[] = [
  busStation(-0.5, 0.9, 0.93, 0.14),
  busStation(-0.488, 0.99, 0.985, 0.1),
  busStation(0.488, 0.99, 0.985, 0.1),
  busStation(0.5, 0.92, 0.95, 0.14),
];

/** How many window pillars a bus shows down each side. */
export const BUS_PILLARS = 7;

/**
 * Glyph sizes in meters, as width, height, length. Visual vocabulary rather
 * than the height priors the placement math ranges with.
 */
export const GLYPH_SIZES = {
  police: [1.95, 1.72, 5],
  car: [1.82, 1.44, 4.6],
  truck: [2.3, 3, 6.8],
  bus: [2.5, 3.1, 11],
  motorcycle: [0.8, 1.5, 2.1],
  bicycle: [0.5, 1.6, 1.8],
  person: [0.6, 1.75, 0.4],
  trafficLight: [0.62, 1.3, 0.3],
} as const satisfies Record<string, readonly [number, number, number]>;
