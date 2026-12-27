/**
 * Scoring stops this far short of the clip's reported length, because a
 * container's duration can run a little past its last decodable frame.
 */
export const END_MARGIN_SEC = 0.25;

export const USAGE = `Usage: pnpm replay --weights model.onnx --labels labels.json --clips-dir dir
  [--arm centered|sweep|look|look-4k|all] [--round-trip-ms 587.5] [--skip-round-trip-ms 50]
  [--threshold 0.85] [--out report.json]`;

export const DEFAULT_REPORT_PATH = "replay-report.json";
