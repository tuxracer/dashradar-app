import { PlaneGeometry } from "three";

/**
 * Shared unit quad, scaled per mesh, for everything painted flat: pools of
 * light, streaks, the ground. Built in the xy plane, so anything laid on the
 * road rotates a quarter turn about x.
 */
export const UNIT_PLANE = new PlaneGeometry(1, 1);

/**
 * The night sky and the color the fog fades to. One value on purpose: fog that
 * does not fade to exactly what is behind the canvas draws a band across the
 * horizon instead of a distance cue.
 */
export const SCENE_SURFACE = "#04050a";

/**
 * The road. Drawn mostly opaque over the mirrored glyphs beneath it, and what
 * shows through is the reflection, so this opacity is how wet the road looks.
 */
export const GROUND_COLOR = "#06070d";

/** Opacity of the road over the reflections under it (see GROUND_COLOR). */
export const GROUND_OPACITY = 0.87;

/** Side of the square road plane, in meters. Fog hides its edge. */
export const GROUND_SIZE_M = 900;

/**
 * Camera position in scene meters: about a driver's eye height, just behind
 * the origin the placements are measured from. Ahead is negative z. A camera
 * lifted and pulled back for an overview draws every object a camera's length
 * too far away.
 */
export const CHASE_CAMERA_POSITION: readonly [number, number, number] = [
  0, 1.7, 1.5,
];

/**
 * Point the camera looks at. Far ahead and near eye level, so the horizon sits
 * mid-screen and the road is not most of the picture.
 */
export const CAMERA_TARGET: readonly [number, number, number] = [0, 1.45, -22];

/**
 * Narrowest vertical field of view the camera takes, in degrees. The view is
 * sized to show the width the phone's camera sees, and this stops a very wide
 * screen from zooming in past it.
 */
export const CAMERA_FOV_MIN_DEG = 24;

/**
 * Widest vertical field of view, in degrees. A portrait screen would need far
 * more than this to show the camera's whole width, and past here the edges
 * stretch.
 */
export const CAMERA_FOV_MAX_DEG = 75;

/** Near clip plane of the chase camera, in meters. */
export const CAMERA_NEAR_M = 0.5;

/** Far clip plane of the chase camera, in meters; past the horizon glow. */
export const CAMERA_FAR_M = 600;

/**
 * Fog band in meters: full color at the near edge, sky-colored at the far, so
 * distant traffic sinks into the night until only its lamps are left.
 */
export const FOG_NEAR_M = 35;

/** Far edge of the fog band, in meters (see FOG_NEAR_M). */
export const FOG_FAR_M = 190;

/** Sky light: cool above, nothing from below, so undersides fall to black. */
export const SKY_LIGHT = { sky: "#51608f", ground: "#05060a", intensity: 0.75 };

/**
 * A cool light from ahead and above, which edges roofs and the far sides of
 * bodies the headlights cannot reach.
 */
export const RIM_LIGHT = {
  color: "#8ea4ff",
  intensity: 1.25,
  position: [5, 9, -22],
} as const;

/**
 * The driver's own headlights: a warm point light at the nose of the car whose
 * reach is what makes a near car bright and a far one a pair of tail lamps.
 */
export const HEADLIGHTS = {
  color: "#ffe9c4",
  intensity: 120,
  distance: 90,
  decay: 1.4,
  position: [0, 1.1, 2.5],
} as const;

/** The patch of road the headlights warm: color, opacity, and its rectangle. */
export const HEADLIGHT_POOL = {
  color: "#ffdcae",
  opacity: 0.085,
  size: [17, 46],
  centerZ: -17,
} as const;

/**
 * City glow along the horizon: a tall strip far ahead, brightest at the ground
 * and gone by its top, and outside the fog so it survives the distance.
 */
export const HORIZON_GLOW = {
  color: "#2a2f7a",
  opacity: 0.34,
  size: [1_100, 23],
  z: -300,
} as const;

/** Distances the range arcs are drawn at, in meters. */
export const RANGE_ARCS_M: readonly number[] = [10, 25, 50, 100];

/**
 * Farthest arc that gets its distance written beside it. Nearer the horizon
 * the labels would stack on top of each other.
 */
export const RANGE_LABEL_MAX_M = 60;

/** Half the angle the range arcs sweep either side of straight ahead. */
export const RANGE_ARC_HALF_SPREAD_RAD = 1.08;

/** Bearing the range labels stand at, in radians left of straight ahead. */
export const RANGE_LABEL_BEARING_RAD = 0.5;

/**
 * Range arcs: color, opacity, and half their painted width in meters, which
 * grows with distance so a far arc does not thin to nothing.
 */
export const RANGE_ARC = {
  color: "#aab8ff",
  opacity: 0.2,
  halfWidthM: 0.03,
  halfWidthPerM: 0.0008,
};

/**
 * Range labels: color, opacity, and their height in meters, which grows with
 * distance so every label is about the same size on the glass.
 */
export const RANGE_LABEL = {
  color: "#c9d2ff",
  opacity: 0.7,
  heightM: 0.2,
  heightPerM: 0.024,
};

/** Canvas font the range labels are drawn in: the HUD's own face. */
export const RANGE_LABEL_FONT = "600 64px Rajdhani, sans-serif";

/**
 * The confidence written over each glyph: color, opacity, and its height as a
 * multiple of the view's height at one meter, since it is drawn the same size
 * on the glass at any range. A tag that shrank with distance would be
 * unreadable on exactly the far objects whose scores are least sure.
 */
export const SCORE_TAG = { color: "#f2f5ff", opacity: 0.9, height: 0.04 };

/** Halo over a lit tail lamp: opacity, and height in meters. */
export const TAIL_HALO = { opacity: 0.6, heightM: 0.7 };

/**
 * The smear a tail lamp leaves on a wet road, running from under the lamp
 * toward the viewer: opacity for a full-width lamp and for a single one, and
 * its length in meters.
 */
export const TAIL_STREAK = { opacity: 0.4, singleOpacity: 0.3, lengthM: 6 };

/** Halo over a traffic signal's lamp: opacity and diameter in meters. */
export const SIGNAL_HALO = { opacity: 0.8, sizeM: 1.1 };

/**
 * Halo over the lit half of a lightbar, and the pool of that color on the road.
 * No light is cast; what sells it is the lamp, halo and pool changing together.
 */
export const LIGHTBAR_GLOW = {
  haloOpacity: 0.95,
  haloSizeM: 3.9,
  poolOpacity: 0.42,
  /** Pool size as multiples of the car's width and length. */
  poolScale: [4.2, 2.1],
} as const;

/**
 * Draw order for everything translucent. Mirrored glyphs go first, the road is
 * laid over them, then light painted on the road, then halos in the air.
 */
export const RENDER_ORDER = { horizon: -1, road: 1, onRoad: 2, glow: 3 };

/** Side of the shared falloff textures, in pixels. */
export const GLOW_TEXTURE_PX = 128;

/**
 * How long a glyph glides from its previous fix to a new one, in ms. Well
 * inside the 1 s scan floor, so a tween always finishes before the next
 * result can land and the invalidation loop is guaranteed to park between
 * scans.
 */
export const TWEEN_MS = 400;

/**
 * Farthest an object may be to get a glyph, in meters. Range is read off the
 * height of a box, and past here a car is under twenty pixels tall in the
 * model's 512-pixel picture: one pixel of error is several meters, and what
 * the detector reports at that size is as often a parked car or a shape in the
 * distance as traffic worth drawing.
 */
export const GLYPH_RANGE_ENTER_M = 60;

/**
 * Range past which a glyph already drawn is taken away, in meters. Farther
 * than the entry range so an object hovering at the limit does not blink.
 */
export const GLYPH_RANGE_EXIT_M = 70;

/**
 * How long a glyph stands after its object was last found, once a scan has
 * looked for it and missed. Longer than a fast detector's dropped frame and
 * shorter than the 1 s scan floor, so a phone's glyph still leaves on its
 * first miss.
 */
export const STANDING_HOLD_MS = 500;

/** Fade-in duration for a newly tracked glyph, in ms. */
export const FADE_IN_MS = 250;

/** Fade-out duration for a glyph whose track has died, in ms. */
export const FADE_OUT_MS = 300;

/**
 * How long a lightbar holds one color before swapping. The one animation here
 * that does not finish on its own, so it is priced deliberately: one rendered
 * frame per flip, five a second, only while a patrol car is on screen.
 */
export const STROBE_PERIOD_MS = 200;

/**
 * Device-pixel-ratio ceiling for the canvas. A 3x phone display would
 * otherwise rasterize nine times the pixels of a 1x one, and fill rate is GPU
 * time the thermal budget would rather spend on inference.
 */
export const DPR_MAX = 1.5;

/**
 * How long a lost WebGL context may stay lost before the recovery ladder
 * escalates (first to a canvas remount, then to the render-failure callback).
 */
export const CONTEXT_RESTORE_TIMEOUT_MS = 4_000;

/**
 * Farthest the orientation rig may pan the camera left or right, radians.
 * About a third of the way to the edge of the view.
 */
export const RIG_YAW_CLAMP_RAD = 0.24;

/** Farthest the orientation rig may pitch the camera up or down, radians. */
export const RIG_PITCH_CLAMP_RAD = 0.115;

/**
 * Time constant of the rig's camera easing, in ms: how long an offset takes to
 * close most of the gap to its target. Smooths hand shake and road vibration
 * into a glide.
 */
export const RIG_SMOOTHING_MS = 120;

/**
 * Time constant of the rig's neutral attitude, in ms. The camera is back within
 * a degree of center about two seconds after the phone stops moving, so a
 * tilted dash mount, a slow turn, or compass drift never holds an offset.
 */
export const RIG_SETTLE_MS = 600;

/**
 * Smallest applied-offset change worth a render, radians. Below this the rig
 * neither touches the camera nor invalidates, which is what keeps a vibrating
 * dash mount from re-rendering the scene for the whole drive; the offset must
 * really move to cost a frame.
 */
export const RIG_DEADBAND_RAD = 0.003;
