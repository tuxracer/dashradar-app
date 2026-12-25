import { isPlainObject, isString } from "remeda";
import { createEngine } from "../extensions/engine";
import type { Engine, EngineOptions } from "../extensions/engine";
import { INPUT_SIZE } from "@/workers/detection/consts";
import type { Runner, RunnerSpec } from "./types";

/** Box values per query in `dets`. */
const BOX_VALUES = 4;

/** Reads engine options out of JSON that came from a spec or the address bar. */
const engineOptions = (raw: Record<string, unknown>): EngineOptions => {
  const { precision, fusion, kernels } = raw;
  return {
    precision:
      precision === "f32" || precision === "f16" ? precision : undefined,
    fusion: fusion === "none" || fusion === "all" ? fusion : undefined,
    kernels: isPlainObject(kernels)
      ? Object.fromEntries(
          Object.entries(kernels).filter((entry): entry is [string, string] =>
            isString(entry[1]),
          ),
        )
      : undefined,
  };
};

/** Adapts the purpose-built engine to the runner interface. */
export const createEngineRunner = (spec: RunnerSpec): Runner => {
  let engine: Engine | undefined;
  const run = async (input: Float32Array<ArrayBuffer>) => {
    if (!engine) {
      throw new Error("Engine used before it was loaded");
    }
    const start = performance.now();
    const { dets, labels } = await engine.run(input);
    return { dets, labels, stageMs: { run: performance.now() - start } };
  };
  return {
    load: async (weights) => {
      const start = performance.now();
      engine = await createEngine(
        weights,
        engineOptions(spec.engineOptions ?? {}),
      );
      // The first run compiles shaders, so it belongs to the load.
      const { dets, labels } = await run(
        new Float32Array(3 * INPUT_SIZE * INPUT_SIZE),
      );
      const queries = dets.length / BOX_VALUES;
      return {
        loadMs: performance.now() - start,
        gpuIo: true,
        labelsDims: [1, queries, queries > 0 ? labels.length / queries : 0],
        engineInfo: engine.info,
      };
    },
    run,
    dispose: async () => {
      const current = engine;
      engine = undefined;
      await current?.dispose();
    },
  };
};
