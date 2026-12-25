import { defineConfig } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CROSS_ORIGIN_ISOLATION_HEADERS,
  ORT_RUNTIME_DIR,
  ORT_VERSION,
  SHORT_COMMIT_SHA,
  ortRuntime,
} from "../vite.shared";

/**
 * The benchmark page: a second, standalone build written into dist/bench/ so it
 * ships at /bench/ of the app's own deployment and inherits its cross-origin
 * isolation headers. It reuses the onnxruntime-web runtime files the app build
 * already emits under /ort/, so run the app build first (`pnpm build` does).
 */
/** The app's version; modules imported from src/ read it at load. */
const APP_VERSION: string = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf-8"),
).version;

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "/bench/",
  publicDir: false,
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __ORT_VERSION__: JSON.stringify(ORT_VERSION),
    __COMMIT_SHA__: JSON.stringify(SHORT_COMMIT_SHA),
    __BENCH_ORT_PATH__: JSON.stringify(`/${ORT_RUNTIME_DIR}/`),
    __BENCH_BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  build: {
    outDir: fileURLToPath(new URL("../dist/bench", import.meta.url)),
    emptyOutDir: true,
    target: "es2022",
  },
  worker: { format: "es" },
  plugins: [ortRuntime({ emit: false })],
  resolve: { tsconfigPaths: true },
  server: { headers: CROSS_ORIGIN_ISOLATION_HEADERS },
  preview: { headers: CROSS_ORIGIN_ISOLATION_HEADERS },
});
