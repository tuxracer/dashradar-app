# Inference performance by device

How long one scan takes on the devices we have measured, where the time goes
inside the model, and what we have learned about why. Add a section here
whenever a device is profiled, so a regression or a driver fix has something to
be compared against.

Status as of December 2026: two devices profiled. On onnxruntime-web 1.27.0 a
Pixel 11 Pro Fold ran the model about eight times slower than an iPhone 17 Pro
Max, with nearly half of its time in one kind of operation, layer
normalization. Upgrading to 1.31.1 cut the Fold's inference from about 860 ms
to about 550 ms, mostly by making layer normalization 2.8 times faster. It is
still the Fold's second largest cost and still far slower than on the iPhone,
which has not been profiled on 1.31.1 yet. A third Fold profile records the
current Small checkpoint on a hot dash mount, where one scan's inference took
about 1.3 seconds. A MacBook Pro is also recorded
below, only as a reference point for what fast hardware does with the model.
In January 2027 LiteRT.js was timed against onnxruntime-web on the Fold and was
slower on both the GPU and the CPU, so the runtime has not changed.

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
| Camera frame     | 1024x1024                                                |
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
multiplies, which is what the iPhone profile below shows: 3% there. Here one
run costs four to six times what a matrix multiply does, and the 38 of them are
nearly half the scan.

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
(Gemm and MatMul) are slow here too. The comparison with the iPhone below puts
numbers on both halves.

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

1. **Upgrade onnxruntime-web.** Done on 24 December 2026, from 1.27.0 to
   1.31.1. See "The Fold on 1.31.1" below: inference fell by 36%. The iPhone
   still needs profiling on the new version.
2. **Export the model without the fused operation**, so normalization runs as
   separate element-wise steps. Tried on 1 January 2027. See "Layer
   normalization split" below: about 10% faster in one reading.
3. **Take the same profile with Throttle inference on and the phone cool**, to
   separate heat from the driver. Both readings above were taken unthrottled.

## The Fold on 1.31.1

Measured 24 December 2026, the same phone and conditions as above, minutes after
the runtime upgrade. Graph capture on, throttle off.

| Stage      | 1.27.0   | 1.31.1   |
| ---------- | -------- | -------- |
| Round trip | 939.8 ms | 587.5 ms |
| Inference  | 858.3 ms | 546.7 ms |
| Preprocess | 78.9 ms  | 38.1 ms  |

| Operation              | 1.27.0         | 1.31.1         | Change       |
| ---------------------- | -------------- | -------------- | ------------ |
| Gemm                   | 180.1 ms ×102  | 180.9 ms ×102  | None         |
| LayerNormalization     | 421.3 ms ×38   | 148.4 ms ×38   | 2.8x faster  |
| MatMul                 | 80.1 ms ×28    | 80.7 ms ×28    | None         |
| Transpose              | 27.5 ms ×81    | 29.6 ms ×79    | None         |
| Softmax                | 26.0 ms ×16    | 27.6 ms ×16    | None         |
| Conv                   | 22.1 ms ×9     | 22.6 ms ×9     | None         |
| SkipLayerNormalization | 13.8 ms ×7     | 14.6 ms ×7     | None         |
| Mul                    | 37.4 ms ×70    | 12.0 ms ×46    | Fewer runs   |
| Gelu                   | not listed     | 11.8 ms ×12    | New          |
| Add                    | 21.2 ms ×45    | 9.9 ms ×33     | Fewer runs   |
| **Timed total**        | 874.4 ms       | 563.4 ms       | 36% less     |

Two things changed and nothing else did.

**Layer normalization went from 11.1 ms a run to 3.9 ms.** That is 273 of the
311 ms saved. It was not predicted: read side by side, the two versions' shaders
have the same one-workgroup-per-row reduction and the same barriers, and 1.31.1
only adds 32-bit float arithmetic and changes how tensors are indexed. So which
difference the PowerVR driver cares about is not known. It is still about 48
times the 0.08 ms the iPhone needed on 1.27.0, and still a quarter of the scan.

**The runtime now fuses the activation function.** `Gelu` appears 12 times,
while `Mul` and `Add` run 24 and 12 times fewer and `Div` has left the list:
each activation used to be five small operations and is now one. On a phone
that pays about half a millisecond per dispatch, that saved roughly 35 ms.

Gemm and MatMul did not move, which fits their being limited by the GPU's raw
speed. They are now the Fold's largest cost at 46% together.

## The Fold hot, on a drive

Measured 26 December 2026 from one screenshot, taken on a dash mount in direct
sun after a long stretch of scanning on a real drive. This is close to the worst
conditions the app meets. Gaps between scans reached about 13 seconds on this
drive, with or without Profile operations on.

| Setup            | Value                                                    |
| ---------------- | -------------------------------------------------------- |
| Model            | `tuxracer/las-vegas-metro-rfdetr-small`, `onnx/model_fp16.onnx`, weights `v5.1` |
| Runtime          | onnxruntime-web 1.31.1, WebGPU, graph capture on         |
| wasm runtime     | 4 threads, cross-origin isolated                         |
| Camera frame     | 1920x1080, sweep on                                      |
| Throttle         | On                                                       |
| Not recorded     | Air temperature, minutes scanned, Android and Chrome versions |

| Stage      | Time      |
| ---------- | --------- |
| Round trip | 5001.1 ms |
| Inference  | 1287.5 ms |
| Preprocess | 87.8 ms   |
| Capture    | 1.7 ms    |
| Overhead   | 3625.7 ms |
| Interval   | 8696.9 ms |

| Operation              | Time per scan | Per run |
| ---------------------- | ------------- | ------- |
| Gemm                   | 356.7 ms ×112 | 3.2 ms  |
| LayerNormalization     | 278.0 ms ×38  | 7.3 ms  |
| MatMul                 | 156.6 ms ×30  | 5.2 ms  |
| Transpose              | 54.9 ms ×90   | 0.6 ms  |
| Softmax                | 53.8 ms ×18   | 3.0 ms  |
| Conv                   | 35.8 ms ×9    | 4.0 ms  |
| SkipLayerNormalization | 27.5 ms ×10   | 2.8 ms  |
| Gelu                   | 22.9 ms ×12   | 1.9 ms  |
| Mul                    | 22.2 ms ×52   | 0.4 ms  |
| Add                    | 17.9 ms ×36   | 0.5 ms  |
| **Timed total**        | 1066.6 ms     |         |

### What this says

**Most of this round trip is not inference.** The worker's own stages add up to
about 1.4 seconds, and the other 3.6 are overhead, time between the frame being
handed over and its result arriving that no stage accounts for.

**The profiler explains part of that at most.** The screenshot is of the fifth
scan of a new worker, the scan that collects and reports the profile, and that
report is counted as overhead. But gaps of up to 13 seconds were seen on the
same drive with Profile operations off. The longest rest the pacing allows is
five seconds, so those were round trips of about eight seconds with no profiler
running. Where that time goes is not known. A screenshot of the debug panel
during one of those gaps, with profiling off, would show whether it sits in
inference or in overhead.

**Inference itself took about 1.3 seconds.** If that were the whole round trip,
the pacing would space scans about five seconds apart, so the gaps seen are not
explained by a slower GPU alone.

**How much of that is heat cannot be read off this profile.** The only cool
profiles of this phone are of the earlier Nano checkpoint. Against the 1.31.1
one above, the three largest operations each cost about 1.8 times as much per
run, but the Small checkpoint may also do more work in each run, so that ratio
mixes heat with the model. A profile of `v5.1` on the same phone, cool and
indoors, would separate the two.

## iPhone 17 Pro Max

Measured 24 December 2026, in Safari, portrait, minutes after the Fold's second
profile and on the same build.

| Setup        | Value                                                                          |
| ------------ | ------------------------------------------------------------------------------ |
| Chip         | Apple A19 Pro                                                                  |
| Model        | `tuxracer/las-vegas-metro-rfdetr-nano`, `onnx/model_fp16.onnx`, weights `v1.0` |
| Runtime      | onnxruntime-web 1.27.0, WebGPU, graph capture disabled (WebKit never uses it)  |
| wasm runtime | 4 threads, cross-origin isolated                                               |
| Camera frame | 1024x1024                                                                      |
| Throttle     | Off                                                                            |
| iOS version  | Not recorded                                                                   |

| Stage      | Reading  |
| ---------- | -------- |
| Round trip | 111.5 ms |
| Inference  | 106.9 ms |
| Preprocess | 2.5 ms   |
| Capture    | 2.1 ms   |
| Decode     | 0.0 ms   |
| Overhead   | 2.1 ms   |

Averaged over 5 scans, 95.7 ms timed, no operation on the CPU:

| Operation          | Runs per scan | Per scan | Share |
| ------------------ | ------------- | -------- | ----- |
| Gemm               | 102           | 40.3 ms  | 42%   |
| MatMul             | 28            | 23.9 ms  | 25%   |
| Transpose          | 81            | 10.7 ms  | 11%   |
| Conv               | 9             | 4.7 ms   | 5%    |
| Mul                | 70            | 3.5 ms   | 4%    |
| Softmax            | 16            | 3.2 ms   | 3%    |
| LayerNormalization | 38            | 3.1 ms   | 3%    |
| Slice              | 24            | 2.3 ms   | 2%    |
| Add                | 45            | 1.3 ms   | 1%    |
| Div                | 18            | 0.5 ms   | 1%    |

This is the shape the model should have: the matrix multiplies carry two thirds
of the time and layer normalization is 3%. `SkipLayerNormalization` is absent
from the list because it fell below the ten slowest, not because it did not run.

## The Fold against the iPhone

Same model, same runtime, same build, same operation counts. The Fold's figures
are from its second profile.

| Operation          | Fold     | iPhone   | Times slower |
| ------------------ | -------- | -------- | ------------ |
| LayerNormalization | 421.3 ms | 3.1 ms   | 136          |
| Div                | 12.5 ms  | 0.5 ms   | 25           |
| Add                | 21.2 ms  | 1.3 ms   | 16           |
| Mul                | 37.4 ms  | 3.5 ms   | 11           |
| Softmax            | 26.0 ms  | 3.2 ms   | 8            |
| Conv               | 22.1 ms  | 4.7 ms   | 4.7          |
| Gemm               | 180.1 ms | 40.3 ms  | 4.5          |
| MatMul             | 80.1 ms  | 23.9 ms  | 3.4          |
| Transpose          | 27.5 ms  | 10.7 ms  | 2.6          |
| **Inference**      | 858.3 ms | 106.9 ms | 8.0          |
| **Preprocess**     | 78.9 ms  | 2.5 ms   | 32           |

Three separate things are going on.

**Heavy arithmetic is three to five times slower.** Conv, Gemm, and MatMul are
where raw GPU throughput shows, and that ratio is about what the hardware gap
between these two chips would predict. Nothing about it looks broken.

**Layer normalization is a different kind of slow.** At 136 times it is thirty
times worse than the heavy operations on the same phone, running the same
shader that costs the iPhone 0.08 ms a time. That rules out the model and the
runtime's shader being slow in themselves, and leaves how the PowerVR driver
executes it. If it ran at the Gemm ratio instead, it would cost about 14 ms and
the Fold's scan would be near 470 ms: still five times the iPhone, but half of
what it is.

**The small element-wise operations are ten to twenty-five times slower.** Add,
Mul, and Div do almost no arithmetic, so their cost is mostly the fixed price of
dispatching a GPU pass at all. The Fold pays roughly half a millisecond for
each, the iPhone a few hundredths. Profiling puts every operation in its own
pass, so a normal scan may pay less of this than the profile shows.

Preprocessing is outside the model and outside the profile, but it is the
largest ratio after layer normalization. That stage draws the frame to a canvas
and reads the pixels back, and the readback is a likely place for the Fold's
time to go. It is under a tenth of the Fold's round trip, so it is not the
first thing to fix.

## MacBook Pro (M4 Max), for reference

Measured 24 December 2026, in Safari on macOS. The app is built for a phone on
a dash mount and a laptop is not a target, so nothing is tuned against these
numbers. They are here to show what the model costs when the GPU is not the
limit.

| Setup         | Value                                                                          |
| ------------- | ------------------------------------------------------------------------------ |
| Chip          | Apple M4 Max, 36 GB                                                            |
| Model         | `tuxracer/las-vegas-metro-rfdetr-nano`, `onnx/model_fp16.onnx`, weights `v1.0` |
| Runtime       | onnxruntime-web 1.31.1, WebGPU, graph capture disabled (WebKit never uses it)  |
| wasm runtime  | 4 threads, cross-origin isolated                                               |
| Camera frame  | 1024x1024                                                                      |
| Throttle      | Off                                                                            |
| macOS version | Not recorded                                                                   |

| Stage      | Reading |
| ---------- | ------- |
| Round trip | 35.1 ms |
| Inference  | 29.3 ms |
| Preprocess | 2.9 ms  |
| Capture    | 2.3 ms  |
| Decode     | 0.0 ms  |
| Overhead   | 2.9 ms  |

Averaged over 5 scans, 28.5 ms timed, no operation on the CPU:

| Operation          | Runs per scan | Per scan | Share |
| ------------------ | ------------- | -------- | ----- |
| Gemm               | 102           | 12.8 ms  | 45%   |
| MatMul             | 28            | 7.8 ms   | 27%   |
| Conv               | 9             | 1.9 ms   | 7%    |
| Transpose          | 79            | 1.8 ms   | 6%    |
| LayerNormalization | 38            | 0.9 ms   | 3%    |
| Slice              | 24            | 0.8 ms   | 3%    |
| Softmax            | 16            | 0.7 ms   | 3%    |
| Mul                | 46            | 0.4 ms   | 1%    |
| Add                | 33            | 0.3 ms   | 1%    |
| Gelu               | 12            | 0.2 ms   | 1%    |

The profile has the same shape as the iPhone's: the matrix multiplies carry
nearly three quarters of the time and layer normalization is 3%. Inference is
about 19 times faster than the Fold on the same runtime, and Gemm about 14
times. The iPhone's 106.9 ms was measured on 1.27.0, so the two Apple devices
are not a like-for-like pair yet.

**Throttling made the same work slower here.** A profile taken minutes earlier
with Throttle inference on read 43.8 ms of inference and 42.2 ms timed, with
every operation about 1.5 times its unthrottled cost and the shares unchanged.
At one scan a second the GPU is busy about 5% of the time, so the likely
reason is that it drops to a lower power state between scans and each scan
starts cold. That is an inference from the two readings, not something we
measured. It matters because phones run throttled in normal use: an
unthrottled profile may understate what a paced scan costs, the opposite of
the heat effect.

## LiteRT.js, tried and not adopted

Measured 1 January 2027 on the Fold, in Chrome 159, with the benchmark page at
`/litert`. The page runs one still picture through each runtime ten times after
a warm-up run and reports the median. A run is the model and the readback of its
output, with no camera, crop, or pacing, so these are not round trips. Whether
the phone was mounted or held, and how warm it was, were not recorded.

Both runtimes ran the same weights, the Small checkpoint at `v5.11`. The LiteRT
file came from RF-DETR's own TFLite export with weights stored as fp16.

| Runtime                                       | Fold     | MacBook Pro (M4 Max) |
| --------------------------------------------- | -------- | -------------------- |
| onnxruntime-web 1.31.1, WebGPU, graph capture | 560.5 ms | 18.3 ms              |
| LiteRT.js 2.6.0, CPU, threaded wasm           | 755.4 ms | 239.6 ms             |
| LiteRT.js 2.6.0, WebGPU                       | 1052.4 ms | 1908.0 ms           |

The three agreed on the picture: the top detection scored 0.870 to 0.877 with
the same box to three decimal places.

**LiteRT's GPU backend takes almost none of this model.** It accepted 51 of the
graph's operations and ran the other 1,875 on the CPU. It turns away tensors
with five or more dimensions, 64-bit integer tensors, the gathers that
deformable attention is built from, and weights stored as fp16. So the WebGPU
row is mostly a CPU run with trips to the GPU and back added, which is why it is
the slowest row on both machines.

**Its CPU path is a real detector but not a faster one.** At 755 ms it is about
a third slower than onnxruntime on the Fold's GPU. It is far from the ten
seconds the old int8 CPU build took on onnxruntime's wasm runtime, which is
worth knowing, but it is not a reason to move.

**Getting the model onto LiteRT's GPU would mean rewriting the graph**, to stay
within four dimensions and 32-bit indices. A conversion straight from PyTorch
might come out closer to that than this one, which goes through ONNX. That was
not tried.

**The onnxruntime row is also the first reading of the Small checkpoint on this
phone away from a hot dash mount.** Its 560 ms sits beside the 1.3 seconds of
inference in the drive profile above, though the two were measured differently
and this phone's temperature was not recorded.

## Layer normalization split

Measured 1 January 2027 on the Fold, with the same page and method as the
LiteRT.js reading above and about ten minutes after it. The split build is the
`v5.11` weights with each of the 48 `LayerNormalization` nodes written out as
nine plain operations, so the runtime never runs the fused shader this phone's
driver handles badly.

| Build                      | Fold, median | Fold, range      | MacBook Pro (M4 Max) |
| -------------------------- | ------------ | ---------------- | -------------------- |
| Shipping `v5.11`           | 539.3 ms     | 527.0 to 562.3   | 18.1 ms              |
| Layer normalization split  | 484.6 ms     | 453.1 to 511.6   | 20.4 ms              |

The split build was 10% faster on the Fold and its slowest run beat the shipping
build's fastest. On the MacBook it was slightly slower, which is what a GPU
with no trouble running the fused node should show. The top detection scored
0.881 against 0.877 with the same box.

**A second reading agrees, though the two builds have not been run in the other
order.** Two minutes later the split build alone gave a 488.4 ms median, ranging
from 481.7 to 501.4. Across the evening the split build read 485 and 488 ms and
the shipping build 539 and 560 ms. Readings on this phone do move between
sessions (the LiteRT CPU figure went from 755 ms to 615 ms with nothing
changed), and the shipping build has only been timed after the split one or
without it, so one run with the shipping build first would close the question.

**The arithmetic has to stay in fp32.** Written in fp16, the squaring overflows
on this model's activations and it detects nothing, which only a real WebGPU run
showed: the same file passed on onnxruntime's CPU provider. So each
normalization is a cast to fp32, nine operations, and a cast back, which is 528
small GPU passes in place of 48 slow ones.

**At this size the gain is heat, not scan rate.** A 540 ms round trip already
scans about every 1.1 seconds and a 485 ms one would sit on the one-second
floor, so the driver sees little difference. The GPU is busy about 10% less per
scan.

## The wide stream, not yet measured

Every drive now asks the camera for 3840x2160, where it once asked for 1024x1024; switching the 4K stream developer option off asks for 1920x1080. A phone that cannot deliver the size asked for grants the nearest it has, which the Resolution pill shows. The number of scans and their pacing do not change, so the inference cost is the profiles above. What changes is capture, and none of that has been measured on a phone yet:

- About twice the pixels go through the sensor pipeline for the whole session at 1920x1080, and eight times at 4K.
- With the detection image on, the whole frame crosses to the worker each scan, and that frame grows by the same factor.
- A frame saved or uploaded is cut from the larger frame, so each file and each picture the upload log keeps grows with it.
- Each scan's `captureMs` in the debug overlay covers the crop and resize, so the first check is that row with 4K stream on and off, on the same phone, in the same light.

The check that settles it is the usual one: a dash-mounted phone in the sun for a full drive, comparing round trip drift and battery draw between the two settings. Add a device section here when that is done.

## Remote scanning

With remote scanning on, a paired computer runs the model and the phone only captures, encodes and sends. A remote reply gets almost no rest before the next capture, so the scan interval is the time one frame takes end to end. The Remote scanning screen and the host page both break the last answered frame into stages, and these four readings were taken from them on 2026-12-28.

Each column is a single frame, not an average, and which phone and which computer were not recorded. The first three were direct connections across the internet with the phone on cellular; the last had both devices on one Wi-Fi network.

| Stage                           | Cellular, JPEG 43 kB | Cellular, WebP 44 kB | Cellular, WebP 28 kB | Wi-Fi, WebP 48 kB |
| ------------------------------- | -------------------- | -------------------- | -------------------- | ----------------- |
| Cut the square, check the scene | 60 ms                | 56 ms                | 57 ms                | 55 ms             |
| Encode                          | 4 ms                 | 57 ms                | 62 ms                | 37 ms             |
| Network, both ways              | 409 ms               | 375 ms               | 254 ms               | 111 ms            |
| Decode on the computer          | 3 ms                 | 6 ms                 | 5 ms                 | 6 ms              |
| Model on the computer           | 63 ms                | 71 ms                | 58 ms                | 61 ms             |
| Other work on the computer      | 37 ms                | 44 ms                | 30 ms                | 42 ms             |
| Total after capture             | 576 ms               | 609 ms               | 466 ms               | 312 ms            |
| Connection round trip           | not shown yet        | 61 ms                | 31 ms                | 13 ms             |

Capture was 3 to 6 ms wherever it was shown, because the detection image was off and only the square was captured. The cutout and saved frame took 0 ms in every reading.

The network row is not measured directly. The computer times its own work and sends that back with the answer, and the row is what remains of the phone's wait once that is taken out, so it also holds any queueing on either side. The connection round trip is the connection's own figure with no frame in it.

**The model is not the cost in these four.** It is 60 to 70 ms of each, so a faster model on the computer would not be noticed. That holds only while the computer's tab is in front. A reading on Wi-Fi with the tab in the background had the model at 189 ms and the computer's other work at 125 ms, about three times the rest, for 477 ms in all. With the tab brought forward the next reading was 204 ms: a 25 kB JPEG, 50 ms to cut and check, 3 ms to encode, 52 ms of network, and 100 ms on the computer, 60 of it the model.

**On cellular, the frame's bytes are the cost.** The network row is four to eight times the connection's round trip, so latency does not explain it. The 28 kB frame crossed about 120 ms faster than the 44 kB one, which points at the phone's uplink, though those two frames were taken under different conditions and are not a rate. The pairing library adds one round trip of its own to any frame over about 16 kB, where it asks the other side to accept the transfer before sending it. That is 30 to 60 ms here and the smaller part.

**On Wi-Fi it splits three ways.** The network, the phone's own work and the computer each take about a third. The network row is still more than two round trips and 48 kB should need on a local network, and where the rest goes has not been found.

**WebP cost encode time and was removed.** The phone once offered WebP as well as JPEG. It took 37 to 62 ms to encode against JPEG's 4 ms, and its frames here were not smaller, though every frame was of a different scene (JPEGs ran from 43 to 77 kB), so the two were never compared on one picture. Frames are always JPEG now.

**Cutting and checking the square was a canvas stall, and is now about half.** In the readings above the phone drew the model's square into a canvas and read the pixels back, 55 to 60 ms every time. A probe showed that any canvas read of the captured frame stalled 43 to 56 ms on this phone, even one of 16 pixels, while copying the same square out of the camera's own frame took 1 to 3 ms. The phone now reads that frame directly and shrinks and converts it in its own code, and the step measured 27 ms, 25 of it the shrink and convert. That figure moved between 25 and 37 ms from frame to frame. With the summing rewritten in WebAssembly the shrink and convert measured 13 ms and the whole step 14 ms, on a frame busy enough to encode to 73 kB.

**Frame size sets the network row on Wi-Fi too.** With the round trip near 12 ms, an 11 kB frame crossed and was answered in 32 ms, frames of 25 to 29 kB in 52 to 100 ms, and a 48 kB one in 111 to 122 ms. The 11 kB frame is the only one small enough to go as a single message, and the gap is more than the one extra round trip the larger transfer is known to add, so the rest of that transfer's cost is still unaccounted for.

**Sending a frame in pieces removed that gap.** The phone now cuts each frame into pieces small enough to go as single messages. On the same Wi-Fi, over 30 frames, the network row was typically 29 ms and ranged from 23 to 114, with a 19 kB frame in two pieces at 26 ms and the whole scan at 160 ms. Across the internet with a 77 ms round trip, nine frames were typically 169 ms and ranged from 95 to 225, against 254 to 409 ms before, though those frames differed in size and the earlier round trips were shorter. A later 30-frame reading on cellular, with the round trip at 111 ms, was typically 195 ms and ranged from 107 to 350; its last frame, 52 kB in four pieces, crossed and was answered in 130 ms for a 240 ms scan. That is under two round trips, so on cellular the connection's own latency is now most of the network row and the frame's size the smaller part.

**Video mode scans about twice as often on the same kind of link.** In video mode the phone sends a video stream and the computer scans it without waiting to be asked. Its first reading, across the internet with an 85 ms round trip and the phone held upright indoors, had the computer receiving 540x960 at 16 frames a second and 2.9 Mbit/s, and scanning it 8 times a second, against 3 to 4 scans a second when sending pictures over a similar connection. That bitrate is about 1.3 GB an hour, more than twice what pictures used. A later reading from the phone's side, on 5G with a 61 ms round trip, showed it scanning from the video and waiting 0 ms for an answer, so a result was already there each time it asked. That says the phone is no longer held up by the link, and nothing about how old each answer was when it was used: the delay from the camera seeing something to its result being used was not measured at the time. The phone's screen now shows it as the age of the answer, and no reading of it has been recorded yet. What the video's compression does to detections was not recorded either.

## Adding a device

Copy the Pixel section's three tables: the setup, the debug panel's stages, and
the OPERATIONS panel. Note the date, whether the phone was mounted in the sun or
held indoors, and anything that was not recorded. State what was measured
separately from what was inferred, the way "What this says" does.
