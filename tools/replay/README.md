# Drive replay

Scores how many seconds of warning the detector gives on recorded drives. It
replays each clip through the app's own scan pipeline on a simulated clock and
compares configurations ("arms"):

- `centered`: the sweep switched off. The phone grants a 1024x1024 stream and
  every scan shrinks the whole square to the model's 512x512 input.
- `sweep`: what the app does today. The phone grants a 1920x1080 stream and
  each scan reads one of two full-height squares, left then right, so the sides
  of the road are read too.
- `look`: the sweep with second looks on. A sighting too weak to alert on earns
  the next scan, a smaller square of the clip's own pixels around it.
- `look-4k`: the same on a 3840x2160 stream. It needs 4K clips, so it runs only
  when named.

Everything that decides the score is imported from `src/`: the pacing rule, the
scene-change gate, the sweep, the decode, the confidence filter, the
tracker, and the meter's signal. The tool adds the clock, the frame reader, and
the arithmetic on the results, so a change to the app moves the score without
anyone editing this directory.

## Running it

It needs `ffmpeg` and `ffprobe` on the path, an ONNX checkpoint on disk, a
folder of clips, and a labels file.

```sh
pnpm replay --weights model.onnx --labels labels.json --clips-dir clips
```

| Option                 | Default              | Meaning                                                 |
| ---------------------- | -------------------- | ------------------------------------------------------- |
| `--arm`                | `all`                | `centered`, `sweep`, `look`, `look-4k`, or `all`        |
| `--round-trip-ms`      | `587.5`              | Capture to result on the phone being emulated           |
| `--skip-round-trip-ms` | `50`                 | The same for a scan the scene-change gate skipped       |
| `--threshold`          | the app's            | Confidence a detection needs to reach the driver        |
| `--out`                | `replay-report.json` | Where the full report is written                        |

The default round trip is the Pixel 11 Pro Fold figure from
`docs/Performance.md`. The skip figure is an estimate; it barely matters,
because the one second scan floor absorbs it.

## Labels

```json
{
  "clips": [
    {
      "file": "drive-01.mp4",
      "passes": [{ "passedAtSec": 41.2, "visibleFromSec": 30 }]
    },
    { "file": "no-patrol.mp4" }
  ]
}
```

`file` is relative to `--clips-dir`. Each pass is one patrol vehicle the drive
went by: `passedAtSec` is when the camera car drew level with it, and
`visibleFromSec` is when a person watching the clip can first make it out. Leave
`visibleFromSec` out and the window opens 30 seconds before the pass. A clip
with no passes is a no-patrol clip; it only counts toward false alarms.

## What the numbers mean

- **Warning** for a pass is `passedAtSec` minus the time of the first scan
  result inside the pass window that put a contact on the meter. A contact is
  the moment the brackets leave idle and the status word leaves SCANNING, the
  first thing a driver sees; the beeper starts within a hair of the same score.
  The time is when the result arrived, not when its frame was captured, so the
  phone's own delay is charged against the warning.
- **Missed** is a pass with no contact anywhere in its window.
- **Median warning** is taken over every pass with a miss counted as zero
  seconds, so an arm cannot look better by missing its hard passes. The report
  file also carries the median over caught passes only.
- **False/hour** counts contact episodes that touch no pass window, per hour of
  footage. Contacts less than 5 seconds apart are one episode. An episode that
  overlaps a window at all is not false, so the few seconds the tracker holds a
  vehicle after it is passed are not charged.
- **Model runs** and **skips** are scans that ran the model and scans the
  scene-change gate answered without it.
- **Busy** is model runs times the round trip, as a share of the footage. This
  is the number the thermal budget is stated in. The two arms should match
  closely; the sweep and second looks change where a scan looks, not how often
  one runs.

The report file adds a per-clip breakdown, the warning measured from the full
alert instead of the first contact, and the timeline of every scan (when it
landed, which view it read, whether the model ran, the signal after it, and the
strongest score the model gave, weak sightings included on a look arm).

## What is emulated, and what is not

- **The clip is the camera.** A clip must be the phone's full-resolution
  recording from the dash mount, 16:9 landscape. The 1024x1024 stream is taken
  as the clip's centered square, and the 1920x1080 stream as the whole clip
  scaled to that size. A view is cut from the clip's own pixels and averaged
  down to 512x512.
- **Nothing is upscaled.** If a view would cover fewer than 512 clip pixels on
  a side, the run stops with an error naming the clip.
- **Timing is simulated, not measured.** One frame is in flight at a time, a
  result lands one round trip after its capture, and the next capture follows
  the app's pacing rule. The model runs on the CPU here and its real speed is
  ignored, so this tool says nothing about how fast a phone runs it. Pick the
  phone with `--round-trip-ms`.
- **The scene-change gate keeps one baseline per square.** A scan is compared
  with the last scan of the same square the model ran on. A look always runs
  the model. Any square that has not run the model for 10 seconds is forced to.
- **Scores can differ slightly from the phone.** ffmpeg's decoder and scaler are
  not the browser's, and the CPU runs the graph in different arithmetic than
  WebGPU. If the fp16 export will not load on the CPU, score with the fp32
  export of the same checkpoint.
- **Not modeled:** camera exposure and focus behavior, rolling motion blur from
  a different sensor mode, thermal throttling changing the round trip mid-drive,
  the worker recycle, and pauses while settings are open.
