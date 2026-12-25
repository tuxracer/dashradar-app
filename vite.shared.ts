import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

// Headers that make the page cross-origin isolated. Without these,
// SharedArrayBuffer is unavailable and onnxruntime-web clamps its wasm runtime
// to one thread. Inference runs on the GPU, but that runtime is what hosts the
// WebGPU execution provider and runs any node the provider cannot take, so the
// thread count still matters. Applied to dev, preview, and (via vercel.json)
// production. `require-corp` works on every browser including Safari; the only
// cross-origin runtime fetch is the Hugging Face model, which is a CORS request
// and so passes the check. The ONNX runtime wasm is served same-origin from
// /ort/ (see ortRuntime below) rather than the jsdelivr CDN precisely so it does
// not need cross-origin exemption.
export const CROSS_ORIGIN_ISOLATION_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

/**
 * onnxruntime-web's bundle build fetches these two files at runtime (the wasm
 * binary and its ES-module glue, including the code its thread workers load).
 * We serve them same-origin from /ort/ instead of letting the runtime pull them
 * from cdn.jsdelivr.net, so cross-origin isolation does not block them and the
 * app keeps no live CDN dependency. The asyncify pair belongs to the
 * "onnxruntime-web/webgpu" bundle the worker imports (native C++ WebGPU EP);
 * the root import would fetch the jsep pair instead, so keep these in sync
 * with the worker's import.
 */
export const ORT_RUNTIME_FILES = [
  "ort-wasm-simd-threaded.asyncify.wasm",
  "ort-wasm-simd-threaded.asyncify.mjs",
] as const;

/** Absolute path to one of onnxruntime-web's shipped runtime files. */
const ortRuntimePath = (file: string): URL =>
  new URL(`./node_modules/onnxruntime-web/dist/${file}`, import.meta.url);

/** Version of the installed onnxruntime-web, injected as __ORT_VERSION__. */
export const ORT_VERSION: string = JSON.parse(
  readFileSync(
    new URL("./node_modules/onnxruntime-web/package.json", import.meta.url),
    "utf-8",
  ),
).version;

/**
 * Where the runtime files are served, with the version in the path. The
 * service worker caches them cache-first by URL, so under a fixed path an
 * upgraded page would be handed the previous version's binary, which holds the
 * kernels and shaders: the upgrade would do nothing, or fail to load against
 * JavaScript built for a different binary.
 */
export const ORT_RUNTIME_DIR = `ort/${ORT_VERSION}`;

/**
 * Serve onnxruntime-web's wasm/mjs runtime from ORT_RUNTIME_DIR in both dev and
 * the build output, copied straight from the installed package (never committed
 * to the repo). The worker points env.wasm.wasmPaths at the same directory so
 * the runtime and its thread workers load same-origin.
 *
 * `emit: false` is for a second build that lands inside the first one's output
 * (the benchmark page under dist/bench/): it still drops the hashed copy and
 * still serves the files in dev, but leaves the one emitted copy to the app.
 */
export const ortRuntime = ({ emit = true } = {}): Plugin => ({
  name: "ort-runtime",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      // Match on the pathname alone: Vite's import analysis appends ?import to
      // dynamic imports of the .mjs, which must not fall through to the SPA
      // index.html fallback.
      const [pathname] = (req.url ?? "").split("?");
      const file = ORT_RUNTIME_FILES.find(
        (name) => pathname === `/${ORT_RUNTIME_DIR}/${name}`,
      );
      if (!file) {
        next();
        return;
      }
      res.setHeader(
        "Content-Type",
        file.endsWith(".wasm") ? "application/wasm" : "text/javascript",
      );
      // Vite's server.headers don't apply to custom middleware responses, and
      // onnxruntime-web's pthread workers load the .mjs as their own script:
      // in a cross-origin-isolated page that response is blocked
      // (ERR_BLOCKED_BY_RESPONSE) unless it carries COEP itself. Blocked
      // thread workers leave InferenceSession.create waiting forever.
      for (const [name, value] of Object.entries(
        CROSS_ORIGIN_ISOLATION_HEADERS,
      )) {
        res.setHeader(name, value);
      }
      res.end(readFileSync(ortRuntimePath(file)));
    });
  },
  generateBundle(_options, bundle) {
    // onnxruntime-web's bundle references the wasm via `new URL(..., import.meta
    // .url)`, so Vite also emits a hashed copy into assets/. wasmPaths points at
    // our /ort/ copy instead, leaving that one unfetched, so drop it rather than
    // ship ~27 MB of dead weight.
    for (const fileName of Object.keys(bundle)) {
      if (
        fileName.includes("ort-wasm-simd-threaded") &&
        !fileName.startsWith("ort/")
      ) {
        delete bundle[fileName];
      }
    }
    if (!emit) {
      return;
    }
    for (const file of ORT_RUNTIME_FILES) {
      this.emitFile({
        type: "asset",
        fileName: `${ORT_RUNTIME_DIR}/${file}`,
        source: readFileSync(ortRuntimePath(file)),
      });
    }
  },
});

const resolveCommitSha = (): string => {
  // Vercel injects this at build time; prefer it so the SHA matches the deployed commit.
  if (process.env.VERCEL_GIT_COMMIT_SHA) {
    return process.env.VERCEL_GIT_COMMIT_SHA;
  }
  try {
    return execFileSync("git", ["rev-parse", "HEAD"]).toString().trim();
  } catch {
    return "unknown";
  }
};

/** Full commit SHA for this build (Vercel env or local git), or "unknown". */
export const COMMIT_SHA: string = resolveCommitSha();

/** Short (7-char) commit SHA shown alongside the app version in settings. */
export const SHORT_COMMIT_SHA: string =
  COMMIT_SHA === "unknown" ? "unknown" : COMMIT_SHA.slice(0, 7);
