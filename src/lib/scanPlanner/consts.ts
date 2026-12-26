/**
 * Weakest score that earns a second look. The wide view shrinks the frame to
 * the model's input, and a distant patrol car that scores well at full detail
 * can score about this in the shrunk picture. On the confidence slider's grid.
 */
export const CANDIDATE_FLOOR = 0.3;

/**
 * Smallest crop factor worth a view of its own. A stream barely larger than the
 * model's input gains nothing from a native tile, so the planner then stays on
 * the wide view and long range reads the road exactly as it does when off.
 */
export const MIN_TILE_ZOOM = 1.5;

/**
 * Tallest box, in native pixels, a tile is still the right view for: half the
 * tile. Past it the vehicle is close enough that the wide view sees it well and
 * a tile would start cutting it off.
 */
export const TILE_FIT_PX = 256;

/**
 * Empty looks a follow survives. A distant target's score wavers around the
 * threshold, and dropping the follow on the first dip would hand the next scans
 * to views that cannot see it.
 */
export const FOLLOW_MAX_MISSES = 1;

/** How long a spot whose second look found nothing is left alone. */
export const REJECTED_LOOK_MS = 10_000;

/**
 * How close to a rejected spot a new weak sighting must be to count as the same
 * one, as a fraction of the frame's short edge.
 */
export const REJECTED_LOOK_RADIUS = 0.08;

/**
 * While following a distant target, every this-many-th scan goes to the wide
 * view so the near road is never left unwatched. Three keeps the target's own
 * sightings within two scan intervals, inside the tracker's coast.
 */
export const FOLLOW_WIDE_EVERY = 3;

/**
 * Where the far tile sits when nothing is steering it: the middle of the frame,
 * which is where a level dash mount puts the horizon.
 */
export const FAR_VIEW_CENTER = { x: 0.5, y: 0.5 } as const;

/**
 * How far past a whole number of squares a frame's shape may run before the
 * sweep adds a view for the remainder, as a fraction of a square.
 */
export const SWEEP_FIT_EPSILON = 0.01;
