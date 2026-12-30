import type { MotionConfig } from "./types";

/**
 * Smallest box height the filter divides by, and so the farthest an object is
 * taken to be. A zero-height box would otherwise put it at infinity.
 */
export const MIN_BOX_HEIGHT = 0.002;

/**
 * Smallest depth a prediction may reach, as one over box height. An object
 * extrapolated through the camera clamps to a box a few frames tall instead of
 * turning inside out.
 */
export const MIN_DEPTH = 0.25;

/**
 * Default filter tuning. A ground unit is roughly two meters with a phone's
 * main camera and a car-sized object, so these read as about 4 m/s² of
 * acceleration and 20 m/s of unknown speed at first sight. Tune on-device.
 */
export const DEFAULT_MOTION_CONFIG: MotionConfig = {
  boxNoise: 0.005,
  acceleration: 2,
  initialSpeed: 10,
};
