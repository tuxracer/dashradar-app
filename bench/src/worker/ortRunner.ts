/// <reference lib="webworker" />
// The /webgpu subpath, as the app's worker imports it: the native WebGPU
// provider, the only build whose kernels cover this graph.
import { env, InferenceSession, Tensor } from "onnxruntime-web/webgpu";
import { INPUT_SIZE } from "@/workers/detection/consts";
import { installShaderOverrides } from "../ortPatch";
import type { OverrideHandle } from "../ortPatch";
import { countGpuCalls } from "./gpuCalls";
import type { Runner, RunnerInfo, RunnerOutput, RunnerSpec } from "./types";

/** Expected output names; used when the graph does not expose them literally. */
const EXPECTED_DETS_NAME = "dets";
const EXPECTED_LABELS_NAME = "labels";

const INPUT_DIMS = [1, 3, INPUT_SIZE, INPUT_SIZE] as const;
const INPUT_LENGTH = 3 * INPUT_SIZE * INPUT_SIZE;

export const describeError = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message || error.name;
  }
  return String(error);
};

type IoNames = { inputName: string; detsName: string; labelsName: string };

const resolveIoNames = (session: InferenceSession): IoNames => ({
  inputName: session.inputNames[0],
  detsName: session.outputNames.includes(EXPECTED_DETS_NAME)
    ? EXPECTED_DETS_NAME
    : session.outputNames[0],
  labelsName: session.outputNames.includes(EXPECTED_LABELS_NAME)
    ? EXPECTED_LABELS_NAME
    : session.outputNames[1],
});

type CaptureIo = {
  device: GPUDevice;
  inputGpuBuffer: GPUBuffer;
  inputTensor: Tensor;
};

type Loaded = IoNames & {
  session: InferenceSession;
  capture?: CaptureIo;
  labelsDims: readonly number[];
};

/**
 * Where a profiled session's printed lines go. The runtime binds `console.log`
 * once as it starts, so this has to be installed before the first session.
 */
const profileSink: { lines: string[] | undefined; installed: boolean } = {
  lines: undefined,
  installed: false,
};

const installProfileSink = () => {
  if (profileSink.installed) {
    return;
  }
  profileSink.installed = true;
  const log = console.log.bind(console);
  console.log = (...args: unknown[]) => {
    if (profileSink.lines) {
      profileSink.lines.push(args.join(" "));
    } else {
      log(...args);
    }
  };
};

/**
 * An onnxruntime-web WebGPU session, built the way the app's worker builds its
 * own (`createCaptureModel`, `warmUpSession` and `detect` in
 * src/workers/detection), so the baseline spec measures the shipping path. Keep
 * the two in step: a change to how the app creates or runs its session belongs
 * here too, or "before" stops meaning what the app does.
 */
export const createOrtRunner = (spec: RunnerSpec, profile: boolean): Runner => {
  if (profile) {
    installProfileSink();
  }
  const extra = spec.sessionOptions ?? {};
  const wantsCapture = spec.capture ?? extra.enableGraphCapture === true;
  const executionProviders = spec.providerObjectForm
    ? [{ name: "webgpu" }]
    : ["webgpu"];
  const captureOptions: InferenceSession.SessionOptions = {
    executionProviders,
    enableGraphCapture: true,
    preferredOutputLocation: "gpu-buffer",
    enableProfiling: profile,
    ...extra,
  };
  // The fallback drops exactly what capture added, whoever asked for it.
  const {
    enableGraphCapture: _capture,
    preferredOutputLocation: _location,
    ...plainExtra
  } = extra;
  void _capture;
  void _location;
  const plainOptions: InferenceSession.SessionOptions = {
    executionProviders,
    enableProfiling: profile,
    ...plainExtra,
  };
  // Each create gets its own copy: the runtime writes its defaults into the
  // options object it is handed, which would leak into the record and into
  // the fallback's options.
  // Zeroed, as the app's own input buffer is for its capture and warm-up runs.
  const zeroInput = new Float32Array(INPUT_LENGTH);
  let loaded: Loaded | undefined;
  let overrides: OverrideHandle | undefined;

  const createCapture = async (weights: Uint8Array): Promise<Loaded> => {
    const session = await InferenceSession.create(
      weights,
      structuredClone(captureOptions),
    );
    let inputGpuBuffer: GPUBuffer | undefined;
    try {
      // From the runtime after session creation, so the buffer lands on the
      // same GPUDevice the backend runs on.
      const device = await env.webgpu.device;
      inputGpuBuffer = device.createBuffer({
        size: zeroInput.byteLength,
        usage:
          GPUBufferUsage.STORAGE |
          GPUBufferUsage.COPY_SRC |
          GPUBufferUsage.COPY_DST,
      });
      const inputTensor = Tensor.fromGpuBuffer(inputGpuBuffer, {
        dataType: "float32",
        dims: INPUT_DIMS,
      });
      const io = resolveIoNames(session);
      device.queue.writeBuffer(inputGpuBuffer, 0, zeroInput);
      const outputs = await session.run({ [io.inputName]: inputTensor });
      // Read before getData(), which downloads and releases the output.
      const labelsDims = outputs[io.labelsName].dims;
      await Promise.all([
        outputs[io.detsName].getData(true),
        outputs[io.labelsName].getData(true),
      ]);
      return {
        session,
        ...io,
        labelsDims,
        capture: { device, inputGpuBuffer, inputTensor },
      };
    } catch (error) {
      inputGpuBuffer?.destroy();
      try {
        await session.release();
      } catch {
        // The session may already be unusable; releasing is best-effort.
      }
      throw error;
    }
  };

  const createPlain = async (weights: Uint8Array): Promise<Loaded> => {
    const session = await InferenceSession.create(
      weights,
      structuredClone(plainOptions),
    );
    const io = resolveIoNames(session);
    const input = new Tensor("float32", zeroInput, INPUT_DIMS);
    const outputs = await session.run({ [io.inputName]: input });
    return { session, ...io, labelsDims: outputs[io.labelsName].dims };
  };

  const run = async (
    input: Float32Array<ArrayBuffer>,
  ): Promise<RunnerOutput> => {
    if (!loaded) {
      throw new Error("Runner used before it was loaded");
    }
    const start = performance.now();
    if (loaded.capture) {
      const { device, inputGpuBuffer, inputTensor } = loaded.capture;
      device.queue.writeBuffer(inputGpuBuffer, 0, input);
      const outputs = await loaded.session.run({
        [loaded.inputName]: inputTensor,
      });
      const ran = performance.now();
      const [dets, labels] = await Promise.all([
        outputs[loaded.detsName].getData(true),
        outputs[loaded.labelsName].getData(true),
      ]);
      if (
        !(dets instanceof Float32Array) ||
        !(labels instanceof Float32Array)
      ) {
        throw new Error("Model outputs are not float32");
      }
      return {
        dets,
        labels,
        stageMs: { run: ran - start, readback: performance.now() - ran },
      };
    }
    const tensor = new Tensor("float32", input, INPUT_DIMS);
    const outputs = await loaded.session.run({ [loaded.inputName]: tensor });
    const dets = outputs[loaded.detsName].data;
    const labels = outputs[loaded.labelsName].data;
    if (!(dets instanceof Float32Array) || !(labels instanceof Float32Array)) {
      throw new Error("Model outputs are not float32");
    }
    return { dets, labels, stageMs: { run: performance.now() - start } };
  };

  return {
    load: async (weights) => {
      // Before the session exists, so every pipeline it builds is seen. The
      // call counter below wraps the same methods and must come off first.
      overrides = spec.shaderOverrides
        ? installShaderOverrides(spec.shaderOverrides)
        : undefined;
      const start = performance.now();
      let captureError: string | undefined;
      if (wantsCapture) {
        try {
          loaded = await createCapture(weights);
        } catch (error) {
          // As the app does: fall back to a plain session and record why.
          captureError = describeError(error);
        }
      }
      loaded ??= await createPlain(weights);
      // A replacement only takes over once it has compiled; wait so the first
      // timed scan already runs on it.
      await overrides?.settled();
      const loadMs = performance.now() - start;
      const gpuCalls = await countGpuCalls(() => run(zeroInput));
      const device = await env.webgpu.device;
      const info: RunnerInfo = {
        loadMs,
        gpuIo: loaded.capture !== undefined,
        captureError,
        labelsDims: [...loaded.labelsDims],
        sessionOptions: loaded.capture ? captureOptions : plainOptions,
        gpuCalls,
        captureEngaged:
          gpuCalls.dispatchWorkgroups > 0 && gpuCalls.createBindGroup === 0,
        deviceFeatures: device ? [...device.features].sort() : undefined,
        shaderOverrides: overrides?.stats(),
      };
      return info;
    },
    run,
    dispose: async () => {
      const current = loaded;
      loaded = undefined;
      current?.capture?.inputGpuBuffer.destroy();
      await current?.session.release();
      overrides?.uninstall();
      overrides = undefined;
    },
    endProfile: () => {
      if (!loaded || !profile) {
        return [];
      }
      profileSink.lines = [];
      try {
        loaded.session.endProfiling();
        return profileSink.lines;
      } finally {
        profileSink.lines = undefined;
      }
    },
  };
};
