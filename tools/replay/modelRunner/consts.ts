import { INPUT_SIZE } from "@/workers/detection/consts";

/** The names the export gives its two outputs; position is the fallback. */
export const DETS_OUTPUT = "dets";
export const LABELS_OUTPUT = "labels";

const RGB_CHANNELS = 3;

/** NCHW, one frame. */
export const INPUT_DIMS: readonly number[] = [
  1,
  RGB_CHANNELS,
  INPUT_SIZE,
  INPUT_SIZE,
];

/** How a replay names itself where the app expects a registry entry. */
export const LOCAL_MODEL_OWNER = "local";
