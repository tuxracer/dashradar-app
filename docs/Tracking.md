# Tracking: object identity between scans

How the app decides that a detection in this scan is the same object it saw in the previous one. The tracker lives in `src/lib/detectionTracker`, pure and unit-tested; the engine steps it once per scan and publishes the result as `scan.tracks`. This page covers what identity is used for, how the matcher is shaped by the app's scan cadence, and the follow-ups held back until real drives demand them.

## What an id is worth

Alerting does not use identity. The meter, the alert ring, and the beeper read the frame's top score whatever object it belongs to, so a broken match never misses a police car. Identity buys continuity in the presentation:

- The scene view glides a glyph between fixes instead of re-creating it each scan, and the glyph's color is seeded from the id.
- A matched track eases its score toward the new value, damping jitter before it reaches the meter.
- An unmatched track coasts for `MAX_COAST_MS`, so one missed detection does not flicker the box and the alert behind it.
- A box cut off by the edge of the square a scan read is a piece of the object, not the object. A piece matches the track it lies inside on a looser score, refreshes it without replacing its whole box, and is itself replaced by the first whole sighting. Without this a vehicle across a sweep boundary alternated between its whole box and a piece every scan, the measured velocity became meaningless, and the prediction threw off new ids.
- Each track runs a motion filter over the ground plane (`src/lib/groundMotion`), so its speed is an estimate weighed against how noisy the box is, never the difference of two scans a few milliseconds apart. The scene view places a track from that filtered state instead of its raw box, which is what keeps a distant vehicle's range from shaking.
- Two tracks of one class whose boxes overlap past the match threshold are folded into the older, so a stray duplicate cannot stand beside the track it duplicates.
- A track no detection claimed may be matched to a weak sighting instead, a box scoring between `WEAK_SIGHTING_FLOOR` and the confidence threshold, on overlap alone. A model's score for one vehicle wanders across the threshold from frame to frame, and each dip used to end the track and mint a new id when the score came back. A weak sighting moves the track's box and keeps it alive; it never starts a track, and it does not touch the score or the clock the meter reads (`strongAt`), so the alert still ends one coast budget after the last sighting over the threshold.
- The scene view draws a track until a scan looks for it and fails to find it. Most scans read only part of the frame, a sweep position or a second look, so each one tells the tracker which part it read, and a track standing somewhere else is left alone instead of counted as missed. A track that was looked for and missed still stands for `STANDING_HOLD_MS` after its last sighting, which covers a fast detector dropping one frame and has always run out by the first miss at a phone's one scan a second.

A wrongly minted id therefore costs a glyph popping instead of gliding, a color change mid-drive, and a smoothing reset. Real costs, but presentation costs, which bounds how much machinery the problem deserves.

## What the scan cadence does to matching

Thermal pacing spaces scans at least a second apart and up to five. Matching a detection to the box where its track was last seen, the natural approach at video rate, fails here in three ways, and each shaped one part of the matcher:

1. **Displacement.** A vehicle with real relative speed moves far in image space in a second, so its new box can overlap its old one weakly or not at all.
2. **Zero carries no signal.** An IoU of 0 says nothing about how near a miss was. Every non-overlapping candidate ties, so overlap alone cannot even prefer the closer one.
3. **Contention.** Ambiguity between same-class candidates grows with the gap, so who-gets-matched-first ordering effects cause id swaps exactly when matching is hardest.

## The matcher, as four slots

Any matcher answers four questions; each answer here is a separable piece of the code:

| Slot    | Question                               | Answer                                                                                              |
| ------- | -------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Predict | Where should this track be by now?     | Its filtered ground position carried on at its filtered speed, drawn back as a box (`predictBox`)    |
| Score   | How well does a detection fit a track? | The stronger of predicted-box IoU and a center-distance term scaled by box size (`pairScore`)        |
| Gate    | When is a match good enough to accept? | The full threshold within one floor-cadence scan, relaxing linearly to a floor by the pacing cap     |
| Assign  | Who wins when candidates compete?      | Every track/detection pair scored up front, then claimed from the strongest pair down                |

Matching never crosses classes: a track's id claims the same object is still there, and an object does not change class. Two constraints hold across the slots. Velocity and the gate are functions of real elapsed milliseconds, never of result counts, because scans arrive anywhere between the pacing floor and cap and anything counted per result would mean a different physical speed at every cadence. And the whole matcher stays pure math over a handful of boxes once per scan, so it costs nothing thermally and tests directly.

The slots are also why future work composes instead of competing: each upgrade below replaces one answer and leaves the rest standing.

## Why prediction runs on the ground

A pinhole camera draws an object of fixed height at a size inversely proportional to its depth. So one over the box's height is the object's depth up to a constant, and the box center's offset from mid-frame, divided by the box's height, is its sideways and vertical position up to a constant. A vehicle moving steadily over the road moves steadily in those three coordinates. It does not in the image, where an approaching car's box grows faster the nearer it gets, and a constant-velocity guess made there falls further behind every scan.

The constants are the focal length, the object's real height, and where the horizon sits. None of them has to be known to filter and predict, so the tracker needs no calibration; only the scene view, which draws meters, applies them. Each coordinate runs a constant-velocity Kalman filter whose measurement noise is worked out from the box: one pixel of height on a distant vehicle is several meters of range, so its range is believed far less than a near one's.

## Later, only on evidence from real drives

**Appearance tiebreaker.** When two same-class candidates are geometrically ambiguous, two cars side by side, a coarse color signature per detection (a small downsample of the box crop) can break the tie as one more term in the pair score. It needs a new field through the worker protocol, so it is its own change, and it waits until drives with the geometric matcher still show swaps.

**Ego-motion.** The motion filter tracks each object relative to the camera, because the phone has no speed input. That is the right frame for prediction, but it means a vehicle holding station ahead reads as standing still, so the scene cannot turn a glyph to its direction of travel or tell a parked car from one keeping pace. GPS speed or the phone's motion sensors would supply it.

## Off the table

Anything that adds work between scans: optical flow, template tracking, or a re-identification network. The scan cadence exists to keep a dash-mounted phone inside its thermal budget, and identity is a presentation concern; it does not get to spend inference-scale watts.
