import type { NormalizedBox } from "@/types";
import { MIN_BOX_HEIGHT, MIN_DEPTH } from "./consts";
import type { AxisState, GroundMotion, MotionConfig } from "./types";

export * from "./consts";
export * from "./types";

/**
 * Motion on the ground plane, estimated from boxes alone.
 *
 * A pinhole camera draws an object of fixed height at a size inversely
 * proportional to its depth, so one over the box height is depth up to a
 * constant, and the box center's offset from mid-frame divided by the box
 * height is the sideways and vertical position up to a constant. An object
 * moving steadily over the ground moves steadily in those three coordinates,
 * which it does not in image space, where an approaching car's box grows ever
 * faster. The constants (focal length, the object's real height, where the
 * horizon sits) never have to be known to filter and predict; only the scene
 * view, which draws meters, needs them.
 *
 * Each coordinate runs a constant-velocity Kalman filter. The measurement
 * noise is worked out from the box, so a distant vehicle's range, where one
 * pixel of box height is several meters, is believed far less than a near one.
 * Motion is relative to the camera: the phone has no speed input.
 */

/** A box as the three ground coordinates and its aspect. */
const measure = (box: NormalizedBox) => {
  const height = Math.max(MIN_BOX_HEIGHT, box.ymax - box.ymin);
  return {
    height,
    lateral: ((box.xmin + box.xmax) / 2 - 0.5) / height,
    vertical: ((box.ymin + box.ymax) / 2 - 0.5) / height,
    depth: 1 / height,
    aspect: (box.xmax - box.xmin) / height,
  };
};

/** Measurement variances of the three coordinates for a box of this size. */
const noiseOf = (
  { height, lateral, vertical }: ReturnType<typeof measure>,
  { boxNoise }: MotionConfig,
) => {
  const center = (boxNoise / height) ** 2;
  return {
    lateral: center * (1 + lateral ** 2),
    vertical: center * (1 + vertical ** 2),
    depth: (boxNoise / height ** 2) ** 2,
  };
};

const startAxis = (
  value: number,
  variance: number,
  { initialSpeed }: MotionConfig,
): AxisState => ({
  value,
  rate: 0,
  valueVariance: variance,
  covariance: 0,
  rateVariance: initialSpeed ** 2,
});

/** One axis carried forward `dt` seconds, growing less sure as it goes. */
const predictAxis = (
  axis: AxisState,
  dt: number,
  { acceleration }: MotionConfig,
): AxisState => {
  const q = acceleration ** 2;
  return {
    value: axis.value + axis.rate * dt,
    rate: axis.rate,
    valueVariance:
      axis.valueVariance +
      2 * dt * axis.covariance +
      dt ** 2 * axis.rateVariance +
      (q * dt ** 4) / 4,
    covariance: axis.covariance + dt * axis.rateVariance + (q * dt ** 3) / 2,
    rateVariance: axis.rateVariance + q * dt ** 2,
  };
};

/** One axis corrected by a measurement of the given variance. */
const correctAxis = (
  axis: AxisState,
  measured: number,
  variance: number,
): AxisState => {
  const total = axis.valueVariance + variance;
  const valueGain = axis.valueVariance / total;
  const rateGain = axis.covariance / total;
  const residual = measured - axis.value;
  return {
    value: axis.value + valueGain * residual,
    rate: axis.rate + rateGain * residual,
    valueVariance: (1 - valueGain) * axis.valueVariance,
    covariance: (1 - valueGain) * axis.covariance,
    rateVariance: axis.rateVariance - rateGain * axis.covariance,
  };
};

/** The motion of an object seen for the first time: here, speed unknown. */
export const startMotion = (
  box: NormalizedBox,
  atMs: number,
  config: MotionConfig,
): GroundMotion => {
  const measured = measure(box);
  const noise = noiseOf(measured, config);
  return {
    lateral: startAxis(measured.lateral, noise.lateral, config),
    vertical: startAxis(measured.vertical, noise.vertical, config),
    depth: startAxis(measured.depth, noise.depth, config),
    aspect: measured.aspect,
    at: atMs,
  };
};

/** The motion after one more sighting of the object. */
export const observeMotion = (
  motion: GroundMotion,
  box: NormalizedBox,
  atMs: number,
  config: MotionConfig,
): GroundMotion => {
  const dt = Math.max(0, atMs - motion.at) / 1_000;
  const measured = measure(box);
  const noise = noiseOf(measured, config);
  const step = (axis: AxisState, value: number, variance: number) =>
    correctAxis(predictAxis(axis, dt, config), value, variance);
  return {
    lateral: step(motion.lateral, measured.lateral, noise.lateral),
    vertical: step(motion.vertical, measured.vertical, noise.vertical),
    depth: step(motion.depth, measured.depth, noise.depth),
    aspect: measured.aspect,
    at: atMs,
  };
};

/**
 * The box the object should fill at `atMs`: its filtered position at the
 * moment of its last sighting, carried on at its filtered speed. Asked for that
 * same moment it is the smoothed box, without the jitter of the raw one.
 */
export const motionBox = (
  motion: GroundMotion,
  atMs: number,
): NormalizedBox => {
  const dt = (atMs - motion.at) / 1_000;
  const at = (axis: AxisState) => axis.value + axis.rate * dt;
  const height = 1 / Math.max(MIN_DEPTH, at(motion.depth));
  const width = motion.aspect * height;
  const centerX = 0.5 + at(motion.lateral) * height;
  const centerY = 0.5 + at(motion.vertical) * height;
  return {
    xmin: centerX - width / 2,
    ymin: centerY - height / 2,
    xmax: centerX + width / 2,
    ymax: centerY + height / 2,
  };
};
