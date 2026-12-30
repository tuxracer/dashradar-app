/**
 * One filtered coordinate: its value, its rate per second, and how unsure the
 * filter is of each (the covariance of the pair).
 */
export type AxisState = {
  value: number;
  rate: number;
  valueVariance: number;
  covariance: number;
  rateVariance: number;
};

/**
 * Where an object is on the ground and how it is moving, as the filter holds
 * it. Each axis is a ground coordinate up to a constant scale: `lateral` and
 * `vertical` are the box center's offset from mid-frame in box heights, and
 * `depth` is one over the box height.
 */
export type GroundMotion = {
  lateral: AxisState;
  vertical: AxisState;
  depth: AxisState;
  /** Width over height of the last box, which a rigid object keeps. */
  aspect: number;
  /** Timestamp in ms of the observation the state stands at. */
  at: number;
};

export type MotionConfig = {
  /** Standard deviation of a box edge from one scan to the next, normalized. */
  boxNoise: number;
  /** How hard an object may accelerate, in ground units per second squared. */
  acceleration: number;
  /** How fast a newly seen object may already be moving, in ground units. */
  initialSpeed: number;
};
