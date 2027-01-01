# Saved detections

The app can save the camera frame behind each detection, so false positives
seen on a drive can be added to the training set. This page covers how to turn
that on, what is in a saved file, and how to get the boxes back out.

## Turning it on

Open Settings, then Developer options, switch developer options on, and switch
on **Save detections**. From then on each detection downloads one JPEG to the
device's downloads folder. Nothing is uploaded unless **Upload to Roboflow** is
also on, which sends the same files to a Roboflow project of yours instead.

A few things decide what gets saved:

- Saves are at least `DETECTION_SAVE_MIN_INTERVAL_MS` apart. Scans land about a
  second apart, so without the gap one vehicle held in view would save a run of
  near-identical frames.
- Only detections the meter counted are saved. Lowering **Min confidence** on
  the same screen widens that, which is how to collect near-misses as well.
- It works on a clip picked from the **Video file** row too, so a recorded
  drive can be mined after the fact.

### Saving what the detector missed

Saved detections only cover what the detector found. For what it should have
found and did not, switch on **Tap to save frame**: a tap anywhere on the
screen downloads the frame in view. Taps on a control, such as the settings
gear, still go to the control. In a view that shows the picture the detector
is reading (the detection view and the model view), only a tap on the picture
itself saves, so a tap on the bars beside it does nothing.

A tap depends on you seeing the vehicle. **Save rejected looks** covers the
case where the detector half saw it. A weak sighting earns a second look, a
closer scan of that spot, and a look that finds nothing strong enough to alert
on is normally thrown away. With the option on, that look is saved. It is
either a patrol vehicle the look missed or a lookalike seen up close, and both
are worth having in a training set.

These files end in `-rejected-zoomed.jpg` and carry `dashradar:Trigger` set to
`rejected`. Their boxes are whatever the look did see, all of it under the
threshold, so treat them as a suggestion and not a label. Uploaded to Roboflow
they go up with no label and no thumbs up or down question, and wait in the
upload log to be rated. They are spaced apart the same way detections are, on
a clock of their own.

Amber rings spread across the screen from the tap, like a drop in water, and a
large check with SAVED shows in the middle for about a second, so the result
can be read in a glance. A red X with NO FRAME, and no rings, means there was
no camera frame to take. These files end in `-manual.jpg`,
carry `dashradar:Trigger` set to `manual`, and have no boxes, since the point
of saving them is that the model had none to offer. Taps are not rate limited.

A frame saved from a second look, the closer scan a weak sighting earns, ends
in `-zoomed.jpg`. Its detections were made on that closer picture, not on the shrunk full view.

Chrome on Android asks once for permission to download multiple files. iOS
Safari asks before every download, which makes the option impractical there.

## What a saved file is

Files are named `dashradar-YYYYMMDD-HHMMSS-mmm.jpg` from the local time of the
save, so they sort in the order they were taken.

The image is the whole camera frame, not the 512 pixel square the model reads
and not the cutout on the contact card. The model only scanned one square of
it, so nothing outside that region was looked at in this frame and an empty
area there says nothing about what the model would have found.

The detections are embedded in the JPEG as an XMP packet. The image data is not
re-encoded to add it.

| Data                          | XMP field                                     | Standard     |
| ----------------------------- | --------------------------------------------- | ------------ |
| Box                           | `Iptc4xmpExt:ImageRegion` / `RegionBoundary`  | IPTC         |
| Label                         | `Iptc4xmpExt:ImageRegion` / `Name`            | IPTC         |
| Score                         | `dashradar:Score`, inside the region          | App-specific |
| The model's own class name    | `dashradar:RawLabel`, inside the region       | App-specific |
| Why it was saved              | `dashradar:Trigger`, `detection` or `manual`  | App-specific |
| Model                         | `dashradar:Model`                             | App-specific |
| Confidence floor              | `dashradar:ConfidenceThreshold`               | App-specific |
| App name, version, and commit | `xmp:CreatorTool`                             | XMP          |
| App URL                       | `Iptc4xmpCore:CreatorContactInfo` / `CiUrlWork` | IPTC       |
| Time of the save, in UTC      | `xmp:CreateDate`                              | XMP          |

Each box is a rectangle in relative units: `rbX` and `rbY` are the left and top
edges, `rbW` and `rbH` the width and height, all as fractions of the image from
its top-left corner. Multiply by the image's pixel size to get pixels.

`RawLabel` is present only where the app folds classes together, such as a
`truck` shown as `vehicle`. `Model` reads `custom` for a model added by URL,
because the app never writes a pasted address anywhere.

The app-specific fields use the namespace
`https://github.com/tuxracer/dashradar-app/ns/1.0/`. They are valid XMP, but
only a tool told about them knows what they mean.

## Getting the metadata out

[ExifTool](https://exiftool.org) reads every field, including the app-specific
ones, with no configuration. To dump a folder of saved files to one JSON file:

```bash
exiftool -json -struct -n -xmp:all -ImageWidth -ImageHeight *.jpg > detections.json
```

`-struct` keeps each region together as one object instead of flattening the
boxes into parallel lists, and `-n` leaves values as the file stores them. One
entry of the result looks like this:

```json
{
  "SourceFile": "dashradar-20261224-153012-123.jpg",
  "CreateDate": "2026:12:24 21:11:14.172Z",
  "CreatorTool": "dashradar@0.1.0+7688d70",
  "Model": "las-vegas-metro-rfdetr-nano",
  "ConfidenceThreshold": 0.7,
  "CreatorContactInfo": { "CiUrlWork": "https://dashradar.app" },
  "ImageRegion": [
    {
      "Name": "police",
      "RegionBoundary": {
        "RbShape": "rectangle",
        "RbUnit": "relative",
        "RbX": 0.4,
        "RbY": 0.5,
        "RbW": 0.2,
        "RbH": 0.3
      },
      "XMP-dashradar:Score": 0.831235
    }
  ],
  "ImageWidth": 1280,
  "ImageHeight": 720
}
```

From there a few lines turn the regions into pixel boxes, the starting point
for any annotation format:

```python
import json

for image in json.load(open("detections.json")):
    width, height = image["ImageWidth"], image["ImageHeight"]
    for region in image.get("ImageRegion", []):
        box = region["RegionBoundary"]
        left, top = box["RbX"] * width, box["RbY"] * height
        print(
            image["SourceFile"],
            region["Name"],
            region["XMP-dashradar:Score"],
            round(left),
            round(top),
            round(left + box["RbW"] * width),
            round(top + box["RbH"] * height),
        )
```

## Keeping the metadata intact

The boxes are the model's guesses, not ground truth. A saved false positive
still needs its box removed or relabeled before it goes into training.

Extract before doing anything else with the files. Annotation services ignore
embedded metadata on upload, and most tools that resize or re-encode an image
drop it, as do messaging apps and some photo-sharing routes off the phone. A
file copy or a cloud-drive sync keeps it.
