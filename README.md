# dashradar.app

Turn a dash-mounted phone into an on-device, computer-vision police detector. A custom model watches the road through the camera and closes a set of brackets around a patrol vehicle as it comes into view, tighter the clearer the view, with an optional beep. You read it at a glance; your eyes stay on the road.

No account, no recording, no images leave the phone.

## Status: alpha

The idea works, and the app is not finished. Treat it as a working proof of concept. It spots patrol vehicles often enough to be useful, and it still misses some and raises some false alarms.

What holds it back is the model's training data, not the app. The dataset has about half the real sightings it needs. The examples that help most are patrol vehicles spotted on real drives through this app's own camera, and photos found online help much less. Those sightings are slow to collect, so expect a few months before the model reaches the quality it is aiming for. This note was written in January 2027.

## Why on-device

Crowd-sourced apps like Waze are only as good as the crowd nearby: no alert reaches you until another driver has reported that patrol car. This app looks at the road itself, so it works right away, without having to wait for another driver to report something first.

Sending each frame to a cloud vision model like Claude or ChatGPT doesn't fit either. This isn't take a photo, get an answer: nobody taps anything, and the camera is scanned on its own about once a second for as long as the drive lasts. That's thousands of frames an hour someone would have to pay for and everything the phone's camera sees while the app is open would land on someone else's servers.

So one of the challenges this app takes on is doing the detection on-device: in the browser, on the phone's GPU, with frames that never leave the device.

## Features

- **Glanceable lock-on display** that closes around a patrol vehicle as it appears and says which side it is on, with an optional beep. No scene to parse, no map to study.
- **Fully on-device**: inference runs in the browser through onnxruntime-web on WebGPU, finishing each scan in under a second.
- **Offline PWA**: install it to the home screen and it works with no connection after the first launch.

## Known issue: iPhone stability

We are unfortunately seeing frequent, intermittent crashes on iPhones: Safari sometimes kills and reloads the page mid-scan, and can give up entirely after repeated kills. Every Android device we have tested runs fine. The root cause is not yet fully pinned down; mitigations and diagnostics have shipped, and [docs/iPhone.md](docs/iPhone.md) tracks the evidence, what has been ruled out, and the remaining suspects.

## Getting started

```bash
pnpm install
pnpm dev   # http://localhost:5173
```

Other commands:

```bash
pnpm build       # Production build (vite build → dist/)
pnpm start       # Serve the production build (vite preview)
pnpm test        # Run tests once (vitest run)
pnpm test:watch  # Run tests in watch mode
pnpm check       # Verify formatting + lint + typecheck
pnpm format      # Auto-fix formatting (prettier --write)
```

## The model

A custom **RF-DETR Small** checkpoint, published as ONNX at [`tuxracer/las-vegas-metro-rfdetr-small`](https://huggingface.co/tuxracer/las-vegas-metro-rfdetr-small). It recognizes Las Vegas Metro patrol vehicles best today, since they make up most of the training data, and the training set keeps growing toward broader coverage. The app streams the weights from Hugging Face on first launch.

The model is not baked in. [docs/Models.md](docs/Models.md) describes what a checkpoint has to look like to run here: tensor signature, head layout, precision, and how to register it.

To collect training data from a drive, a developer option saves the frame behind each detection with its boxes embedded in the JPEG. [docs/SavedDetections.md](docs/SavedDetections.md) covers the file format and how to extract it. A second developer option uploads those frames to your own Roboflow project instead, with a thumbs up or down on each detection to label it on the spot; it is off unless you switch it on and enter a project and API key.

## History

This started in 2022 as a hand-written prototype built on TensorFlow.js and a stock COCO object detector, and was rewritten from scratch in 2026 around a purpose-trained model on WebGPU. [docs/Legacy.md](docs/Legacy.md) covers where it came from and what changed.

## License

[MIT](LICENSE)
