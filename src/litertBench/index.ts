/**
 * The /litert page: times the detection model on LiteRT.js and on the
 * onnxruntime-web setup the app ships, one after the other on the same picture,
 * so the two runtimes can be compared on a real phone. A standalone page with
 * its own entry point, so nothing here is loaded by the app itself.
 */
// An alias for @litertjs/core; see ./litertjs.d.ts for why.
import {
  loadAndCompile,
  loadLiteRt,
  Tensor as LiteRtTensor,
  unloadLiteRt,
} from "litert-runtime";
import type { CompiledModel } from "litert-runtime";
// The /webgpu subpath, as in the app's worker, so both sides use the same EP.
import {
  env,
  InferenceSession,
  Tensor as OrtTensor,
} from "onnxruntime-web/webgpu";
import {
  BENCH_INPUT_SIZE,
  BENCH_MEAN,
  BENCH_STD,
  DEFAULT_TIMED_RUNS,
  LITERT_MODEL_URL,
  ONNX_MODEL_URL,
  ONNX_SPLIT_MODEL_URL,
  ORT_THREAD_CAP,
  SAMPLE_IMAGE_URL,
  TOP_DETECTIONS_SHOWN,
} from "./consts";

export * from "./consts";

/** One decoded query: its best class, that class's score, and its box. */
type BenchDetection = {
  classIndex: number;
  score: number;
  /** Center x, center y, width, height, each 0..1 of the input square. */
  box: readonly [number, number, number, number];
};

/** What one runtime's run hands back, in the layout both models share. */
type RawOutput = {
  /** `[queries, 4]` boxes, flattened. */
  dets: Float32Array;
  /** `[queries, classes]` logits, flattened. */
  labels: Float32Array;
};

/** A loaded model, whichever runtime holds it. */
type BenchRunner = {
  /** Lines describing how the model was set up, for the report. */
  notes: string[];
  run: () => Promise<RawOutput>;
  release: () => Promise<void>;
};

/** One runtime's finished benchmark. */
type BenchResult = {
  title: string;
  notes: string[];
  loadMs: number;
  firstRunMs: number;
  runMs: number[];
  output: RawOutput;
};

/** The input picture in both layouts: channels first for ONNX, last for LiteRT. */
type BenchInput = { nchw: Float32Array<ArrayBuffer>; nhwc: Float32Array };

/** The page's element with this id, checked to be the kind the caller expects. */
const element = <T extends HTMLElement>(
  id: string,
  kind: abstract new () => T,
): T => {
  const found = document.getElementById(id);
  if (!(found instanceof kind)) {
    throw new Error(`Missing #${id}`);
  }
  return found;
};

/** A copy of one output's data, which both runtimes hand back as float32. */
const floats = (data: unknown): Float32Array => {
  if (!(data instanceof Float32Array)) {
    throw new Error("An output is not float32");
  }
  return Float32Array.from(data);
};

const statusLine = element("status", HTMLParagraphElement);
const report = element("report", HTMLPreElement);

const setStatus = (text: string) => {
  statusLine.textContent = text;
};

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message || error.name : String(error);

/** Let the page paint between steps, so the status line keeps up. */
const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });

/** Download a file whole, reporting progress on the status line. */
const download = async (url: string, label: string): Promise<Uint8Array> => {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`${label}: HTTP ${response.status}`);
  }
  const total = Number(response.headers.get("Content-Length")) || 0;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    loaded += value.byteLength;
    const megabytes = (loaded / 1e6).toFixed(1);
    setStatus(
      total
        ? `Downloading ${label}: ${Math.round((loaded / total) * 100)}%`
        : `Downloading ${label}: ${megabytes} MB`,
    );
  }
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

/** The picture to scan: one the visitor picked, or the model repo's sample. */
const loadPicture = async (): Promise<ImageBitmap> => {
  const picked = element("picture", HTMLInputElement).files?.[0];
  if (picked) {
    return createImageBitmap(picked);
  }
  const response = await fetch(SAMPLE_IMAGE_URL);
  if (!response.ok) {
    throw new Error(`Sample picture: HTTP ${response.status}`);
  }
  return createImageBitmap(await response.blob());
};

/**
 * Cut the picture's center square, scale it to the input size and normalize it,
 * the same steps the app's worker takes.
 */
const prepareInput = (picture: ImageBitmap): BenchInput => {
  const canvas = element("preview", HTMLCanvasElement);
  canvas.width = BENCH_INPUT_SIZE;
  canvas.height = BENCH_INPUT_SIZE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    throw new Error("No 2D canvas");
  }
  const side = Math.min(picture.width, picture.height);
  context.drawImage(
    picture,
    (picture.width - side) / 2,
    (picture.height - side) / 2,
    side,
    side,
    0,
    0,
    BENCH_INPUT_SIZE,
    BENCH_INPUT_SIZE,
  );
  const { data } = context.getImageData(
    0,
    0,
    BENCH_INPUT_SIZE,
    BENCH_INPUT_SIZE,
  );
  const pixels = BENCH_INPUT_SIZE * BENCH_INPUT_SIZE;
  const nchw = new Float32Array(3 * pixels);
  const nhwc = new Float32Array(3 * pixels);
  for (let i = 0; i < pixels; i += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      const value =
        (data[i * 4 + channel] / 255 - BENCH_MEAN[channel]) /
        BENCH_STD[channel];
      nchw[channel * pixels + i] = value;
      nhwc[i * 3 + channel] = value;
    }
  }
  return { nchw, nhwc };
};

/** Where LiteRT.js runs the model. */
type LiteRtAccelerator = "webgpu" | "wasm";

/**
 * Load the model on LiteRT.js. The converter moves the input to channels last,
 * so the layout is read off the model rather than assumed.
 *
 * Each accelerator gets the wasm build that suits it: JSPI is what lets the GPU
 * path hand the operations it cannot take to the CPU one at a time, and the
 * CPU path wants threads.
 */
const createLiteRtRunner = async (
  accelerator: LiteRtAccelerator,
  input: BenchInput,
): Promise<BenchRunner> => {
  const build = accelerator === "webgpu" ? "jspi" : "threads";
  const modelUrl =
    new URLSearchParams(location.search).get("model") ?? LITERT_MODEL_URL;
  const picked = element("litert-file", HTMLInputElement).files?.[0];
  const bytes = picked
    ? new Uint8Array(await picked.arrayBuffer())
    : await download(modelUrl, "LiteRT model");
  setStatus("Starting LiteRT.js");
  // A second load keeps the first build, so drop whatever an earlier run left.
  try {
    unloadLiteRt();
  } catch {
    // Nothing was loaded.
  }
  await loadLiteRt(`${import.meta.env.BASE_URL}litert/${__LITERT_VERSION__}/`, {
    threads: build === "threads",
    jspi: build === "jspi",
  });
  setStatus("Compiling the LiteRT model");
  const model: CompiledModel = await loadAndCompile(bytes, { accelerator });
  const [inputDetails] = model.getInputDetails();
  const outputDetails = model.getOutputDetails();
  const channelsLast = inputDetails.shape[3] === 3;
  const data = channelsLast ? input.nhwc : input.nchw;
  // Told apart by shape, since the converter renames and may reorder outputs.
  const detsIndex = outputDetails.findIndex(
    (detail) => detail.shape[detail.shape.length - 1] === 4,
  );
  const labelsIndex = outputDetails.findIndex(
    (_detail, index) => index !== detsIndex,
  );
  if (detsIndex < 0 || labelsIndex < 0) {
    throw new Error("The LiteRT model has no boxes or no scores output");
  }
  const describe = (details: typeof outputDetails) =>
    details
      .map((detail) => `${detail.name} [${[...detail.shape].join(",")}]`)
      .join("  ");
  return {
    notes: [
      `LiteRT.js ${__LITERT_VERSION__}, ${accelerator}, ${build} build`,
      ...(accelerator === "webgpu"
        ? [
            `all of it on the GPU: ${model.isFullyAccelerated ? "yes" : "NO, the rest runs on the CPU"}`,
          ]
        : []),
      `model: ${picked ? picked.name : modelUrl} (${(bytes.byteLength / 1e6).toFixed(1)} MB)`,
      `input: ${describe([inputDetails])}`,
      `outputs: ${describe(outputDetails)}`,
    ],
    run: async () => {
      const tensor = new LiteRtTensor(data, [...inputDetails.shape]);
      const outputs = await model.run(tensor);
      tensor.delete();
      // Reading the data back is what waits for the GPU to finish.
      const onCpu = await Promise.all(
        outputs.map((output) => output.moveTo("wasm")),
      );
      const read = (index: number) => floats(onCpu[index].toTypedArray());
      const result = { dets: read(detsIndex), labels: read(labelsIndex) };
      for (const held of [...outputs, ...onCpu]) {
        if (!held.deleted) {
          held.delete();
        }
      }
      return result;
    },
    release: async () => {
      model.delete();
    },
  };
};

/**
 * Load the app's model on onnxruntime-web the way the app's worker does: graph
 * capture with GPU buffers first, a plain WebGPU session if that is refused.
 */
const createOrtRunner = async (
  modelUrl: string,
  input: BenchInput,
): Promise<BenchRunner> => {
  env.wasm.wasmPaths = `${import.meta.env.BASE_URL}ort/${__ORT_VERSION__}/`;
  env.wasm.numThreads = Math.min(
    navigator.hardwareConcurrency || ORT_THREAD_CAP,
    ORT_THREAD_CAP,
  );
  const bytes = await download(modelUrl, "ONNX model");
  const shape = [1, 3, BENCH_INPUT_SIZE, BENCH_INPUT_SIZE];
  const base = [
    `onnxruntime-web ${__ORT_VERSION__}, webgpu, ${env.wasm.numThreads} wasm threads`,
    `model: ${modelUrl} (${(bytes.byteLength / 1e6).toFixed(1)} MB)`,
  ];
  setStatus("Creating the onnxruntime session");
  let captureError: string | undefined;
  try {
    const session = await InferenceSession.create(bytes, {
      executionProviders: ["webgpu"],
      enableGraphCapture: true,
      preferredOutputLocation: "gpu-buffer",
    });
    const device = await env.webgpu.device;
    const buffer = device.createBuffer({
      size: input.nchw.byteLength,
      usage:
        GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_SRC |
        GPUBufferUsage.COPY_DST,
    });
    const tensor = OrtTensor.fromGpuBuffer(buffer, {
      dataType: "float32",
      dims: shape,
    });
    return {
      notes: [...base, "graph capture: on"],
      run: async () => {
        device.queue.writeBuffer(buffer, 0, input.nchw);
        const outputs = await session.run({ [session.inputNames[0]]: tensor });
        const [dets, labels] = await Promise.all([
          outputs.dets.getData(true),
          outputs.labels.getData(true),
        ]);
        return {
          dets: floats(dets),
          labels: floats(labels),
        };
      },
      release: async () => {
        buffer.destroy();
        await session.release();
      },
    };
  } catch (error) {
    captureError = describeError(error);
  }
  const session = await InferenceSession.create(bytes, {
    executionProviders: ["webgpu"],
  });
  return {
    notes: [...base, `graph capture: refused (${captureError})`],
    run: async () => {
      const outputs = await session.run({
        [session.inputNames[0]]: new OrtTensor("float32", input.nchw, shape),
      });
      return {
        dets: floats(outputs.dets.data),
        labels: floats(outputs.labels.data),
      };
    },
    release: () => session.release(),
  };
};

const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x));

/** Every query's best class and box, highest score first. Slot 0 is background. */
const decode = ({ dets, labels }: RawOutput): BenchDetection[] => {
  const queries = dets.length / 4;
  const classes = labels.length / queries;
  const detections: BenchDetection[] = [];
  for (let query = 0; query < queries; query += 1) {
    let classIndex = 1;
    for (let index = 2; index < classes; index += 1) {
      if (
        labels[query * classes + index] > labels[query * classes + classIndex]
      ) {
        classIndex = index;
      }
    }
    detections.push({
      classIndex,
      score: sigmoid(labels[query * classes + classIndex]),
      box: [
        dets[query * 4],
        dets[query * 4 + 1],
        dets[query * 4 + 2],
        dets[query * 4 + 3],
      ],
    });
  }
  return detections.sort((a, b) => b.score - a.score);
};

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

const milliseconds = (value: number): string => `${value.toFixed(1)} ms`;

/** Load one runtime's model, run it the asked number of times, and let it go. */
const benchmark = async (
  title: string,
  create: (input: BenchInput) => Promise<BenchRunner>,
  input: BenchInput,
): Promise<BenchResult> => {
  const timedRuns =
    Number(element("runs", HTMLInputElement).value) || DEFAULT_TIMED_RUNS;
  const loadStartedAt = performance.now();
  const runner = await create(input);
  const loadMs = performance.now() - loadStartedAt;
  try {
    setStatus(`${title}: first run`);
    await nextFrame();
    const firstStartedAt = performance.now();
    let output = await runner.run();
    const firstRunMs = performance.now() - firstStartedAt;
    const runMs: number[] = [];
    for (let run = 0; run < timedRuns; run += 1) {
      setStatus(`${title}: run ${run + 1} of ${timedRuns}`);
      await nextFrame();
      const startedAt = performance.now();
      output = await runner.run();
      runMs.push(performance.now() - startedAt);
    }
    return { title, notes: runner.notes, loadMs, firstRunMs, runMs, output };
  } finally {
    await runner.release();
  }
};

const describeResult = (result: BenchResult): string => {
  const top = decode(result.output)
    .slice(0, TOP_DETECTIONS_SHOWN)
    .map(
      ({ classIndex, score, box }) =>
        `  class ${classIndex}  ${score.toFixed(3)}  box ${box.map((value) => value.toFixed(3)).join(" ")}`,
    );
  return [
    `== ${result.title} ==`,
    ...result.notes,
    `load and compile: ${milliseconds(result.loadMs)}`,
    `first run: ${milliseconds(result.firstRunMs)}`,
    `${result.runMs.length} runs: median ${milliseconds(median(result.runMs))}, fastest ${milliseconds(Math.min(...result.runMs))}, slowest ${milliseconds(Math.max(...result.runMs))}`,
    `each: ${result.runMs.map((value) => value.toFixed(0)).join(" ")}`,
    "top detections:",
    ...top,
  ].join("\n");
};

/**
 * How far apart two runtimes' answers are on the same picture. Both keep the
 * model's query order, so the outputs compare slot for slot.
 */
const describeAgreement = (a: BenchResult, b: BenchResult): string => {
  if (
    a.output.labels.length !== b.output.labels.length ||
    a.output.dets.length !== b.output.dets.length
  ) {
    return `== ${a.title} against ${b.title} ==\nThe two outputs are different sizes, so they were not compared.`;
  }
  let scoreGap = 0;
  for (let i = 0; i < a.output.labels.length; i += 1) {
    scoreGap = Math.max(
      scoreGap,
      Math.abs(sigmoid(a.output.labels[i]) - sigmoid(b.output.labels[i])),
    );
  }
  // Only the best detection's box: slots that score near zero trade places
  // between runtimes, and their boxes mean nothing.
  const [bestA] = decode(a.output);
  const [bestB] = decode(b.output);
  const boxGap = Math.max(
    ...bestA.box.map((value, index) => Math.abs(value - bestB.box[index])),
  );
  const speedup = median(b.runMs) / median(a.runMs);
  return [
    `== ${a.title} against ${b.title} ==`,
    `largest score difference on any query: ${scoreGap.toFixed(4)}`,
    `box difference on the top detection: ${boxGap.toFixed(4)}`,
    `speed: ${speedup.toFixed(2)}x onnxruntime's (above 1 is faster)`,
  ].join("\n");
};

/** What the page is running on, for a report pasted somewhere else. */
const describeDevice = async (): Promise<string> => {
  const lines = [
    `build ${__COMMIT_SHA__}`,
    navigator.userAgent,
    `cross-origin isolated: ${crossOriginIsolated ? "yes" : "no"}`,
  ];
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    if (adapter) {
      const { vendor, architecture, device, description } = adapter.info;
      lines.push(
        `gpu: ${[vendor, architecture, device, description].filter(Boolean).join(" / ")}`,
        `shader-f16: ${adapter.features.has("shader-f16") ? "yes" : "no"}`,
      );
    } else {
      lines.push("gpu: no WebGPU adapter");
    }
  } catch (error) {
    lines.push(`gpu: ${describeError(error)}`);
  }
  return lines.join("\n");
};

const buttons = [...document.querySelectorAll<HTMLButtonElement>("button")];

/** Everything the page can time, in the order a full run takes them. */
const PLANS = [
  {
    key: "litert-gpu",
    title: "LiteRT.js on WebGPU",
    create: (input: BenchInput) => createLiteRtRunner("webgpu", input),
  },
  {
    key: "litert-cpu",
    title: "LiteRT.js on the CPU",
    create: (input: BenchInput) => createLiteRtRunner("wasm", input),
  },
  {
    key: "ort-split",
    title: "onnxruntime-web, layer normalization split",
    create: (input: BenchInput) =>
      createOrtRunner(
        new URLSearchParams(location.search).get("onnx") ??
          ONNX_SPLIT_MODEL_URL,
        input,
      ),
  },
  {
    key: "ort",
    title: "onnxruntime-web on WebGPU",
    create: (input: BenchInput) => createOrtRunner(ONNX_MODEL_URL, input),
  },
] as const;

/** Run one plan, or all of them in turn, and write the report. */
const runBenchmarks = async (which: (typeof PLANS)[number]["key"] | "all") => {
  for (const button of buttons) {
    button.disabled = true;
  }
  const sections: string[] = [];
  const write = () => {
    report.textContent = sections.join("\n\n");
  };
  try {
    sections.push(await describeDevice());
    write();
    setStatus("Loading the picture");
    const picture = await loadPicture();
    const input = prepareInput(picture);
    picture.close();
    const results: BenchResult[] = [];
    let baseline: BenchResult | undefined;
    for (const plan of PLANS) {
      if (which !== "all" && plan.key !== which) {
        continue;
      }
      try {
        const result = await benchmark(plan.title, plan.create, input);
        results.push(result);
        if (plan.key === "ort") {
          baseline = result;
        }
        sections.push(describeResult(result));
      } catch (error) {
        sections.push(`== ${plan.title} ==\nFAILED: ${describeError(error)}`);
      }
      write();
    }
    // Against onnxruntime, which is what the app answers with today.
    if (baseline) {
      for (const result of results) {
        if (result !== baseline) {
          sections.push(describeAgreement(result, baseline));
        }
      }
      write();
    }
    setStatus("Done");
  } catch (error) {
    setStatus(`Failed: ${describeError(error)}`);
  } finally {
    for (const button of buttons) {
      button.disabled = false;
    }
  }
};

for (const button of buttons) {
  const { plan } = button.dataset;
  const key =
    plan === "all" ? plan : PLANS.find((known) => known.key === plan)?.key;
  if (key) {
    button.addEventListener("click", () => {
      void runBenchmarks(key);
    });
  }
}
element("copy", HTMLButtonElement).addEventListener("click", () => {
  void navigator.clipboard
    .writeText(report.textContent ?? "")
    .then(() => setStatus("Report copied"));
});
element("runs", HTMLInputElement).value = String(DEFAULT_TIMED_RUNS);
