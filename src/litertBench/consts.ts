/**
 * The release both runtimes are timed on. The two files below have to come from
 * the same weights, or the page compares checkpoints instead of runtimes.
 */
const BENCH_REVISION = "v5.11";

/** The model repo's files at the benchmarked release. */
const BENCH_REPO_URL = `https://huggingface.co/tuxracer/las-vegas-metro-rfdetr-small/resolve/${BENCH_REVISION}`;

/** The weights the app runs today, for the onnxruntime side of the comparison. */
export const ONNX_MODEL_URL = `${BENCH_REPO_URL}/onnx/model_fp16.onnx`;

/**
 * The same ONNX weights with every LayerNormalization node written out as plain
 * arithmetic, to see whether a phone whose driver runs the fused node badly
 * does better without it. The arithmetic stays fp32 between two casts, because
 * squaring in fp16 overflows on this model and leaves it detecting nothing.
 * Pinned to a commit like the LiteRT file below; `?onnx=` overrides it.
 */
export const ONNX_SPLIT_MODEL_URL =
  "https://huggingface.co/tuxracer/las-vegas-metro-rfdetr-small/resolve/63e0cc4e646c978891ba9a199edf46eaeac3c1af/spike/model_fp16_lnsplit.onnx";

/**
 * The same weights converted for LiteRT, on a branch of the model repo kept
 * apart from its releases. Pinned to a commit because the service worker caches
 * models by address and would keep serving an old file from a moving one.
 * `?model=` on the page's address overrides it.
 */
export const LITERT_MODEL_URL =
  "https://huggingface.co/tuxracer/las-vegas-metro-rfdetr-small/resolve/c06999a98fec1df95ddcf3d7a4a188236c131d34/litert/model_fp16.tflite";

/** The picture both runtimes read unless another is picked. */
export const SAMPLE_IMAGE_URL = `${BENCH_REPO_URL}/reference/test.jpg`;

/** Square input edge both models expect. */
export const BENCH_INPUT_SIZE = 512;

/** ImageNet channel means (R, G, B), as the app's worker normalizes its input. */
export const BENCH_MEAN: readonly [number, number, number] = [
  0.485, 0.456, 0.406,
];

/** ImageNet channel standard deviations (R, G, B). */
export const BENCH_STD: readonly [number, number, number] = [
  0.229, 0.224, 0.225,
];

/** Timed runs per press, after the first run, which compiles shaders. */
export const DEFAULT_TIMED_RUNS = 10;

/** Detections listed under a result, highest score first. */
export const TOP_DETECTIONS_SHOWN = 3;

/** Wasm threads for onnxruntime, matching the app's worker. */
export const ORT_THREAD_CAP = 4;
