import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { InferenceSession, Tensor } from "onnxruntime-node";
import type { DetectionModel } from "@/lib/detectionModels";
import { readOnnxMetadata } from "@/lib/onnxMetadata";
import {
  decodeDetections,
  preprocess,
  resolveLoadedModel,
} from "@/workers/detection/inference";
import { inputImageData } from "../simulateDrive";
import type { InferFrame } from "../simulateDrive";
import {
  DETS_OUTPUT,
  INPUT_DIMS,
  LABELS_OUTPUT,
  LOCAL_MODEL_OWNER,
} from "./consts";
import { ModelRunnerError } from "./types";

export * from "./consts";
export * from "./types";

/** A stand-in for the model that sees nothing, for exercising the replay path. */
export const emptyModel: InferFrame = async () => [];

const INPUT_LENGTH = INPUT_DIMS.reduce((total, dim) => total * dim, 1);

const float32Output = (
  outputs: InferenceSession.OnnxValueMapType,
  name: string,
): Float32Array => {
  const { data } = outputs[name];
  if (!(data instanceof Float32Array)) {
    throw new ModelRunnerError(
      "UNSUPPORTED_OUTPUT",
      `Output "${name}" is not fp32, so the app's decode cannot read it.`,
    );
  }
  return data;
};

/**
 * Load an ONNX checkpoint on the CPU and return a runner that preprocesses and
 * decodes exactly as the app's worker does: the same input tensor, the head
 * width off the `labels` output, the classes off the file's own metadata.
 */
export const loadOnnxModel = async (
  weightsPath: string,
): Promise<InferFrame> => {
  const weights = await readFile(weightsPath);
  const metadata = readOnnxMetadata(weights);
  let session: InferenceSession;
  try {
    session = await InferenceSession.create(weights);
  } catch (error) {
    throw new ModelRunnerError(
      "SESSION_FAILED",
      `Could not load ${weightsPath} on the CPU: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const inputName = session.inputNames[0];
  const detsName = session.outputNames.includes(DETS_OUTPUT)
    ? DETS_OUTPUT
    : session.outputNames[0];
  const labelsName = session.outputNames.includes(LABELS_OUTPUT)
    ? LABELS_OUTPUT
    : session.outputNames[1];

  const runSession = (input: Float32Array) =>
    session.run({ [inputName]: new Tensor("float32", input, INPUT_DIMS) });

  // The head width is only known off a run, so one on zeros comes first.
  const warmUp = await runSession(new Float32Array(INPUT_LENGTH));
  const entry: DetectionModel = {
    id: weightsPath,
    owner: LOCAL_MODEL_OWNER,
    slug: basename(weightsPath),
    file: weightsPath,
  };
  const model = resolveLoadedModel(warmUp[labelsName].dims, entry, metadata);

  return async (rgba512, floor) => {
    const outputs = await runSession(preprocess(inputImageData(rgba512)));
    return decodeDetections(
      float32Output(outputs, detsName),
      float32Output(outputs, labelsName),
      floor,
      model,
    );
  };
};
