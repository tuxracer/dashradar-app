# Inference performance by device

How long one scan takes on the devices we have measured, where the time goes
inside the model, and what we have learned about why. Add a section here
whenever a device is profiled, so a regression or a driver fix has something to
be compared against.

Status as of December 2026: one device profiled, a Pixel 11 Pro Fold, which runs
the model several times slower than an iPhone. About half of that time is one
kind of operation, layer normalization. No fix has been tried yet.

## Taking a profile

Everything here comes from two developer options, so a profile can be taken on
a phone with no cable.

1. In Settings, open Developer options and switch on **Debug overlay** and
   **Profile operations**.
2. Close the app and open it again. Profiling is decided at launch.
3. Let it scan. After `PROFILE_SCANS` scans an OPERATIONS panel appears beside
   the debug panel, or under it in portrait.
4. Screenshot both panels. The debug panel's `runtime`, `browser`, and `device` rows
   record what was measured. Browser and OS versions are not shown, because
   browsers freeze them to resist fingerprinting; note those by hand.

The OPERATIONS panel lists the slowest kinds of model operation: average
milliseconds per scan, how many times that operation runs per scan, and its
share of everything timed. The numbers are GPU execution time from the
runtime's own timestamp queries, with the session's first run left out because
it compiles shaders.

Three things to know when reading one:

- **Ignore the round trip until the panel appears.** Timing forces each
  operation into its own GPU pass, so the profiled scans are slower than normal
  ones. That stops once the profile is reported.
- **The "timed" total should be close to the debug panel's inference time.** If
  it is far below, the time is going somewhere other than GPU execution.
- **`(cpu)` after an operation** means the GPU provider could not take it and
  it ran on the CPU, which is a finding in itself. **`gpu timing unsupported`**
  means the device has no timestamp queries and only CPU operations are listed.

Record whether **Throttle inference** was on. With it off the GPU is busy
nearly all the time, and a phone that has heated up runs the same work slower.

## Pixel 11 Pro Fold

Measured 24 December 2026, in Chrome on Android, portrait, handheld indoors.

| Setup            | Value                                                    |
| ---------------- | -------------------------------------------------------- |
| Chip and GPU     | Tensor G6, Imagination PowerVR CXTP-48-1536              |
| Model            | `tuxracer/las-vegas-metro-rfdetr-nano`, `onnx/model_fp16.onnx`, weights `v1.0` |
| Runtime          | onnxruntime-web 1.27.0, WebGPU, graph capture on         |
| wasm runtime     | 4 threads, cross-origin isolated                         |
| Camera frame     | 1024x1024, zoom 1x                                       |
| Throttle         | Off                                                      |
| Android and Chrome versions | Not recorded                                  |

### Where a scan's time goes

Two readings fourteen minutes apart, the second while profiling had finished.

| Stage      | First reading | Second reading |
| ---------- | ------------- | -------------- |
| Round trip | 945.8 ms      | 916.2 ms       |
| Inference  | 879.8 ms      | 872.9 ms       |
| Preprocess | 64.0 ms       | 42.2 ms        |
| Capture    | 0.6 ms        | 1.0 ms         |
| Decode     | 0.1 ms        | 0.0 ms         |
| Overhead   | 1.9 ms        | 1.1 ms         |

Inference is about 95% of the round trip. Capturing the frame, moving it to the
worker, and decoding the result are all negligible, so nothing in the app's own
pipeline accounts for the slowness.

For comparison, an iPhone 16e turns in round trips of 250 to 280 ms on the same
model (see [iPhone.md](iPhone.md)). No operation profile has been taken on an
iPhone yet.

### Where inference's time goes

Averaged over 5 scans. The timed total was 878.5 ms, matching the inference
reading, and no operation ran on the CPU.

| Operation              | Runs per scan | Per scan | Share | Per run |
| ---------------------- | ------------- | -------- | ----- | ------- |
| LayerNormalization     | 38            | 420.5 ms | 48%   | 11.1 ms |
| Gemm                   | 102           | 181.7 ms | 21%   | 1.8 ms  |
| MatMul                 | 28            | 80.1 ms  | 9%    | 2.9 ms  |
| Mul                    | 70            | 38.5 ms  | 4%    | 0.6 ms  |
| Transpose              | 81            | 27.9 ms  | 3%    | 0.3 ms  |
| Softmax                | 16            | 26.5 ms  | 3%    | 1.7 ms  |
| Conv                   | 9             | 22.2 ms  | 3%    | 2.5 ms  |
| Add                    | 45            | 21.1 ms  | 2%    | 0.5 ms  |
| SkipLayerNormalization | 7             | 13.9 ms  | 2%    | 2.0 ms  |
| Div                    | 18            | 12.7 ms  | 1%    | 0.7 ms  |

A second profile eleven minutes later, after a relaunch, came back within 1% on
every row: 874.4 ms timed, layer normalization 421.3 ms and 48%. The result is
repeatable, not one odd run.

### What this says

**The slowness is not uniform.** Layer normalization is light arithmetic and
should be a few percent of a transformer's time, well behind the matrix
multiplies. Here one run costs four to six times what a matrix multiply does,
and the 38 of them are nearly half the scan.

**The likely cause is the shape of the runtime's shader, not the amount of
work.** In onnxruntime 1.27.0 the WebGPU layer normalization shader
(`onnxruntime/core/providers/webgpu/nn/layer_norm.cc`) gives every row its own
workgroup and sums it through memory shared between the group's threads, with a
`workgroupBarrier()` at each step of the reduction. For this model that is
thousands of small thread groups doing little arithmetic and a lot of
synchronizing. The PowerVR driver appears to handle that pattern badly. This is
an inference from the shader source and the numbers above; we have not found it
documented, and have not confirmed it by changing the shader.

**The GPU is also slower at ordinary work.** With layer normalization at zero a
scan would still take about 460 ms, so the fused and plain matrix multiplies
(Gemm and MatMul) are slow here too.

**Graph capture is not the problem.** It is on, and its fallback was not taken.

### Background on this GPU

None of this is specific to this app. Reviews of the Tensor G6 describe an
adequate CPU with a weak GPU: roughly half the graphics performance of
Snapdragon phones at the same price, falling to about 72% of its own peak under
sustained load. The Pixel 10's closely related PowerVR GPU has a record of
WebGPU compute running far below what the hardware suggests:

- An [onnxruntime issue](https://github.com/microsoft/onnxruntime/issues/33970)
  reports one model at about 20 seconds per pass against 243 ms for another on
  the same phone, while a plain compute dispatch ran in 10 ms.
- A [llama.cpp WebGPU port](https://github.com/ngxson/wllama/issues/307) found
  PowerVR slower than its own CPU build, and blamed read-write storage
  bindings, per-submit wait overhead on Android, and particular shaders.
- [One project](https://github.com/barakplasma/media-clusterer/pull/47) gave up
  on WebGPU for PowerVR devices altogether.
- The Pixel 10 shipped with an old PowerVR driver, and
  [later Android updates](https://www.xda-developers.com/google-pixel-10-fixes-key-performance-bottleneck-with-new-gpu-drivers/)
  replaced it. GPU drivers arrive with system updates on these phones.

### What to try

Cheapest first. Each one is judged by taking the profile again.

1. **Upgrade onnxruntime-web.** The latest release is 1.31.1. The layer
   normalization shader has been reworked upstream since 1.27.0, including
   [a change](https://github.com/microsoft/onnxruntime/pull/34484) that shares
   workgroups between short rows and cut GPU time by 1.5 to 4.7 times on a
   desktop GPU. Other changes moved its arithmetic to 32-bit floats for
   accuracy ([one](https://github.com/microsoft/onnxruntime/pull/32896),
   [two](https://github.com/microsoft/onnxruntime/pull/33365)), which could
   cost time. None of it was measured on PowerVR.
2. **Export the model without the fused operation**, so normalization runs as
   separate element-wise steps, which cost about half a millisecond each on
   this phone. That means an export that does not emit `LayerNormalization` and
   a session setting that stops the runtime fusing the steps back together. The
   gain is uncertain.
3. **Take the same profile with Throttle inference on and the phone cool**, to
   separate heat from the driver. Both readings above were taken unthrottled.
4. **Take a profile on an iPhone**, to see what share layer normalization takes
   on a GPU where the model runs well.

## Adding a device

Copy the Pixel section's three tables: the setup, the debug panel's stages, and
the OPERATIONS panel. Note the date, whether the phone was mounted in the sun or
held indoors, and anything that was not recorded. State what was measured
separately from what was inferred, the way "What this says" does.
