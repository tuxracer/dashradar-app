import type {
  GpuProbe,
  LoadedInfo,
  ProfileReply,
  RunnerSpec,
  ScanReply,
  WorkerReply,
  WorkerRequest,
} from "../worker/types";

/** A load covers a download on a slow link plus compiling hundreds of shaders. */
const LOAD_TIMEOUT_MS = 600_000;

/**
 * Longest any other request may take before the worker is treated as hung. A
 * hung worker fires no error of its own, so without a bound the run would
 * wait on it forever.
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

/** Distributive, so each request variant loses its own `id`. */
type RequestBody = WorkerRequest extends infer R
  ? R extends WorkerRequest
    ? Omit<R, "id">
    : never
  : never;

type Pending = {
  resolve: (reply: WorkerReply) => void;
  reject: (error: Error) => void;
  onProgress?: (text: string) => void;
};

export type BenchWorker = {
  probe: (waiveShaderF16: boolean) => Promise<GpuProbe>;
  load: (
    modelUrl: string,
    spec: RunnerSpec,
    options: { profile?: boolean; onProgress?: (text: string) => void },
  ) => Promise<LoadedInfo>;
  /** Takes ownership of `frame`; it is transferred and closed by the worker. */
  scan: (frame: ImageBitmap) => Promise<ScanReply>;
  endProfile: () => Promise<ProfileReply>;
  /** Release the runner, then end the worker. Safe to call twice. */
  close: () => Promise<void>;
};

/**
 * One inference worker holding one runner. Each path under test gets its own,
 * so two paths never share a runtime instance or a GPU device, and ending a
 * candidate gives back everything it allocated.
 */
export const spawnBenchWorker = (
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
): BenchWorker => {
  const worker = new Worker(new URL("../worker/index.ts", import.meta.url), {
    type: "module",
  });
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let closed = false;

  const failAll = (message: string) => {
    for (const { reject } of pending.values()) {
      reject(new Error(message));
    }
    pending.clear();
  };

  worker.onmessage = (event: MessageEvent<WorkerReply>) => {
    const reply = event.data;
    const entry = pending.get(reply.id);
    if (!entry) {
      return;
    }
    if (reply.type === "progress") {
      entry.onProgress?.(reply.text);
      return;
    }
    pending.delete(reply.id);
    if (reply.type === "error") {
      entry.reject(new Error(reply.message));
    } else {
      entry.resolve(reply);
    }
  };
  worker.onerror = (event) => {
    failAll(event.message || "The inference worker crashed");
  };

  const request = (
    body: RequestBody,
    {
      transfer = [],
      timeoutMs = requestTimeoutMs,
      onProgress,
    }: {
      transfer?: Transferable[];
      timeoutMs?: number;
      onProgress?: (text: string) => void;
    } = {},
  ): Promise<WorkerReply> =>
    new Promise((resolve, reject) => {
      if (closed) {
        reject(new Error("The inference worker was already closed"));
        return;
      }
      const id = nextId;
      nextId += 1;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`No answer to "${body.type}" after ${timeoutMs} ms`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (reply) => {
          clearTimeout(timer);
          resolve(reply);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
        onProgress,
      });
      worker.postMessage({ ...body, id }, transfer);
    });

  const unexpected = (reply: WorkerReply) =>
    new Error(`Unexpected "${reply.type}" reply from the inference worker`);

  return {
    probe: async (waiveShaderF16) => {
      const reply = await request({ type: "probe", waiveShaderF16 });
      if (reply.type !== "probe") {
        throw unexpected(reply);
      }
      return reply.probe;
    },
    load: async (modelUrl, spec, { profile = false, onProgress }) => {
      const reply = await request(
        { type: "load", modelUrl, spec, profile },
        { timeoutMs: Math.max(LOAD_TIMEOUT_MS, requestTimeoutMs), onProgress },
      );
      if (reply.type !== "load") {
        throw unexpected(reply);
      }
      return reply.info;
    },
    scan: async (frame) => {
      const reply = await request(
        { type: "scan", frame },
        { transfer: [frame] },
      );
      if (reply.type !== "scan") {
        throw unexpected(reply);
      }
      return reply.scan;
    },
    endProfile: async () => {
      const reply = await request({ type: "end-profile" });
      if (reply.type !== "end-profile") {
        throw unexpected(reply);
      }
      return reply.profile;
    },
    close: async () => {
      if (closed) {
        return;
      }
      try {
        // Best-effort: terminating frees the same memory less politely.
        await request({ type: "dispose" }, { timeoutMs: 5_000 });
      } catch {
        // A hung or crashed worker is ended below either way.
      }
      closed = true;
      failAll("The inference worker was closed");
      worker.terminate();
    },
  };
};
