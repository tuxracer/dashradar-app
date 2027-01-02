import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import type { Connect, Plugin } from "vite";

// Headers that make the page cross-origin isolated. Without these,
// SharedArrayBuffer is unavailable and onnxruntime-web clamps its wasm runtime
// to one thread. Inference runs on the GPU, but that runtime is what hosts the
// WebGPU execution provider and runs any node the provider cannot take, so the
// thread count still matters. Applied to dev and preview; vercel.json sets production's,
// where Chromium gets `credentialless` instead. `require-corp` works on every
// browser including Safari; the only
// cross-origin runtime fetch is the Hugging Face model, which is a CORS request
// and so passes the check. The ONNX runtime wasm is served same-origin from
// /ort/ (see ortRuntime below) rather than the jsdelivr CDN precisely so it does
// not need cross-origin exemption.
const CROSS_ORIGIN_ISOLATION_HEADERS = {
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
const ORT_RUNTIME_FILES = [
  "ort-wasm-simd-threaded.asyncify.wasm",
  "ort-wasm-simd-threaded.asyncify.mjs",
] as const;

/** Absolute path to one of onnxruntime-web's shipped runtime files. */
const ortRuntimePath = (file: string): URL =>
  new URL(`./node_modules/onnxruntime-web/dist/${file}`, import.meta.url);

/** Version of the installed onnxruntime-web, injected as __ORT_VERSION__. */
const ORT_VERSION: string = JSON.parse(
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
const ORT_RUNTIME_DIR = `ort/${ORT_VERSION}`;

/**
 * Serve onnxruntime-web's wasm/mjs runtime from ORT_RUNTIME_DIR in both dev and
 * the build output, copied straight from the installed package (never committed
 * to the repo). The worker points env.wasm.wasmPaths at the same directory so
 * the runtime and its thread workers load same-origin.
 */
const ortRuntime = (): Plugin => ({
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
    for (const file of ORT_RUNTIME_FILES) {
      this.emitFile({
        type: "asset",
        fileName: `${ORT_RUNTIME_DIR}/${file}`,
        source: readFileSync(ortRuntimePath(file)),
      });
    }
  },
});

/** Version of the installed @litertjs/core, injected as __LITERT_VERSION__. */
const LITERT_VERSION: string = JSON.parse(
  readFileSync(
    new URL("./node_modules/@litertjs/core/package.json", import.meta.url),
    "utf-8",
  ),
).version;

/** LiteRT.js's wasm builds, which it picks between at run time. */
const LITERT_RUNTIME_SOURCE = new URL(
  "./node_modules/@litertjs/core/wasm/",
  import.meta.url,
);

/** Where those builds are served, versioned for the same reason as the ORT ones. */
const LITERT_RUNTIME_DIR = `litert/${LITERT_VERSION}`;

/**
 * Everything the /litert benchmark page needs beyond its own script: LiteRT.js's
 * wasm builds served same-origin, so cross-origin isolation does not block
 * them, and the page itself answering at /litert on the dev and preview
 * servers, as vercel.json's rewrite has it in production.
 */
const litertBench = (): Plugin => {
  const servePage: Connect.NextHandleFunction = (req, _res, next) => {
    const [pathname, query] = (req.url ?? "").split("?");
    if (pathname === "/litert") {
      req.url = query ? `/litert.html?${query}` : "/litert.html";
    }
    next();
  };
  return {
    name: "litert-bench",
    configureServer(server) {
      server.middlewares.use(servePage);
      server.middlewares.use((req, res, next) => {
        const [pathname] = (req.url ?? "").split("?");
        const prefix = `/${LITERT_RUNTIME_DIR}/`;
        const file = pathname.startsWith(prefix)
          ? pathname.slice(prefix.length)
          : undefined;
        if (!file || !readdirSync(LITERT_RUNTIME_SOURCE).includes(file)) {
          next();
          return;
        }
        res.setHeader(
          "Content-Type",
          file.endsWith(".wasm") ? "application/wasm" : "text/javascript",
        );
        // The threaded build's workers load this script as their own, which a
        // cross-origin-isolated page blocks unless the response carries COEP.
        for (const [name, value] of Object.entries(
          CROSS_ORIGIN_ISOLATION_HEADERS,
        )) {
          res.setHeader(name, value);
        }
        res.end(readFileSync(new URL(file, LITERT_RUNTIME_SOURCE)));
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use(servePage);
    },
    generateBundle() {
      for (const file of readdirSync(LITERT_RUNTIME_SOURCE)) {
        this.emitFile({
          type: "asset",
          fileName: `${LITERT_RUNTIME_DIR}/${file}`,
          source: readFileSync(new URL(file, LITERT_RUNTIME_SOURCE)),
        });
      }
    },
  };
};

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
const COMMIT_SHA: string = resolveCommitSha();

/** Short (7-char) commit SHA shown alongside the app version in settings. */
const SHORT_COMMIT_SHA: string =
  COMMIT_SHA === "unknown" ? "unknown" : COMMIT_SHA.slice(0, 7);

const commitShaMeta = (): Plugin => ({
  name: "commit-sha-meta",
  transformIndexHtml: (html) =>
    html.replace(
      "</head>",
      `  <meta name="version" content="${COMMIT_SHA}" />\n  </head>`,
    ),
});

// Generous ceiling for the JS/CSS bundle. The onnxruntime-web .wasm runtime is
// excluded from globPatterns below (the glob omits wasm/mjs): it is served from
// /ort/ by the ortRuntime plugin and cached on demand by the "ort-runtime"
// CacheFirst route instead of precached, matching how the model weights load
// (fetched on first use, then available offline) rather than front-loading
// ~27 MB into the service-worker install.
const PRECACHE_MAX_FILE_SIZE = 40_000_000;

const pwa = () =>
  VitePWA({
    registerType: "autoUpdate",
    // main.tsx registers the worker itself, to decide when an update reloads.
    injectRegister: false,
    manifest: {
      name: "dashradar",
      short_name: "dashradar",
      description:
        "Turn your phone into a dashcam with live on-device object detection. Runs entirely in the browser, works offline, and no data leaves your device.",
      display: "standalone",
      start_url: "/",
      background_color: "#000000",
      theme_color: "#000000",
      icons: [
        { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
        {
          src: "/icon-maskable-512.png",
          sizes: "512x512",
          type: "image/png",
          purpose: "maskable",
        },
      ],
    },
    workbox: {
      // Has to stay imported: it is what makes page loads ask the network
      // before the precache, and it must run ahead of the routes below.
      importScripts: ["sw-navigation.js"],
      // The plugin only sets these itself when it also writes the registration.
      // The update flow depends on both: a new worker takes over at once, and
      // that takeover is what the page watches for.
      skipWaiting: true,
      clientsClaim: true,
      // woff2 only, no legacy woff. @fontsource emits both per subset and the
      // CSS lists woff2 first, so the woff copies are never requested by any
      // browser that gets this far: WebGPU support (which probeWebGpu requires
      // before the app runs at all) postdates universal woff2 support by years.
      // Precaching them just doubled the font entries on every install.
      globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2}"],
      // Rajdhani is a Devanagari-and-Latin typeface, and its @font-face rules
      // carry a unicode-range, so a browser rendering this app's uppercase
      // Latin HUD never requests the Devanagari subsets. The precache does not
      // read unicode-range though: it globs files, so it was storing 234 KB of
      // glyphs on every install that nothing would ever fetch. Excluding them
      // here fixes that without touching how the font is declared, which is
      // load-bearing (see the import note in main.tsx).
      // The /litert benchmark's runtime is also left out: a page nobody but a
      // developer opens must not add to every install.
      globIgnores: [
        "**/*devanagari*",
        "litert/**",
        "litert.html",
        "assets/litert-*.js",
      ],
      maximumFileSizeToCacheInBytes: PRECACHE_MAX_FILE_SIZE,
      runtimeCaching: [
        {
          // The onnxruntime-web wasm/mjs runtime, served same-origin from /ort/
          // by the ortRuntime plugin; cache-first so the app cold-loads offline
          // after the first run without precaching ~27 MB up front.
          urlPattern: ({ url, sameOrigin }) =>
            sameOrigin && url.pathname.startsWith("/ort/"),
          handler: "CacheFirst",
          options: {
            cacheName: "ort-runtime",
            // Exactly one version's files. Each version has its own URLs, so
            // caching a new one pushes the count over and the least recently
            // used entries, the previous version's, are evicted. Anything
            // larger would keep a dead ~27 MB runtime per upgrade.
            expiration: { maxEntries: ORT_RUNTIME_FILES.length },
            cacheableResponse: { statuses: [0, 200] },
          },
        },
        {
          // The ONNX weights are downloaded at runtime; cache-first so the
          // model survives offline cold-loads. Hugging Face by hostname
          // (the resolve URL 302s to a signed CDN address, and Workbox keys on
          // the stable request URL), plus any .onnx anywhere, since a model can
          // be added as a plain link to a file on any host.
          urlPattern: ({ url }) =>
            url.hostname === "huggingface.co" || url.pathname.endsWith(".onnx"),
          handler: "CacheFirst",
          options: {
            cacheName: "model-cache",
            // Headroom for added models: each revision-pinned URL is its own entry.
            expiration: { maxEntries: 8 },
            cacheableResponse: { statuses: [0, 200] },
          },
        },
      ],
    },
  });

/** App version read from package.json, injected into the bundle as __APP_VERSION__. */
const APP_VERSION: string = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf-8"),
).version;

/**
 * Release identifier for uploaded source maps. Must match the runtime `release`
 * in src/instrument.ts (both built from __APP_VERSION__ and __COMMIT_SHA__) so
 * production stack traces resolve against the artifacts uploaded here.
 */
const SENTRY_RELEASE = `dashradar@${APP_VERSION}+${SHORT_COMMIT_SHA}`;

/**
 * True when a Sentry auth token is available (set in the Vercel build
 * environment). Source-map generation and upload are gated on it, so ordinary
 * builds without the token skip both and never emit orphan .map files.
 */
const SENTRY_SOURCE_MAPS_ENABLED: boolean = !!process.env.SENTRY_AUTH_TOKEN;

/**
 * Upload source maps to Sentry so production (minified) stack traces resolve to
 * original source. Runs only when SENTRY_SOURCE_MAPS_ENABLED, and must come
 * after every other plugin. The org auth token embeds its own region (the org
 * is in Sentry's EU region), so no url is set here. The token is a secret read
 * from the environment, never committed.
 *
 * reactComponentAnnotation must stay off. It stamps data-sentry-* attributes
 * on JSX elements, and react-three-fiber reads dashed props as nested object
 * paths (the same mechanism as material-opacity), so an annotated element
 * inside the scene view's Canvas throws at mount and the scene renders black.
 * Its ignoredComponents option does not help: it suppresses only each
 * component's root annotation while nested elements keep theirs. The breakage
 * exists only in builds where this token is set, so a local build looks fine
 * while the deployed one is broken; re-enabling this means proving the scene
 * view renders in a build made with SENTRY_AUTH_TOKEN present.
 */
const sentrySourceMaps = (): Plugin[] =>
  SENTRY_SOURCE_MAPS_ENABLED
    ? sentryVitePlugin({
        org: "derek-petersen",
        project: "dashradar",
        authToken: process.env.SENTRY_AUTH_TOKEN,
        release: { name: SENTRY_RELEASE },
        sourcemaps: { filesToDeleteAfterUpload: ["./dist/**/*.map"] },
      })
    : [];

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __ORT_VERSION__: JSON.stringify(ORT_VERSION),
    __LITERT_VERSION__: JSON.stringify(LITERT_VERSION),
    __COMMIT_SHA__: JSON.stringify(SHORT_COMMIT_SHA),
  },
  // "hidden" emits source maps but strips the sourceMappingURL comment, so
  // browsers never load them; the Sentry plugin uploads them and deletes the
  // .map files from dist afterward. Off entirely when the token is absent.
  build: {
    sourcemap: SENTRY_SOURCE_MAPS_ENABLED ? "hidden" : false,
    // The benchmark page is a second entry rather than a route, so the app's
    // own bundle carries none of it.
    rolldownOptions: { input: ["index.html", "litert.html"] },
  },
  plugins: [
    react(),
    tailwindcss(),
    commitShaMeta(),
    ortRuntime(),
    litertBench(),
    pwa(),
    ...sentrySourceMaps(),
  ],
  resolve: {
    tsconfigPaths: true,
    // The name the benchmark page imports LiteRT.js under, so TypeScript never
    // loads the package's own types (see src/litertBench/litertjs.d.ts).
    alias: { "litert-runtime": "@litertjs/core" },
  },
  server: { headers: CROSS_ORIGIN_ISOLATION_HEADERS, open: true },
  preview: { headers: CROSS_ORIGIN_ISOLATION_HEADERS },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./vitest.setup.ts"],
    // Sidecar `tests.ts`/`tests.tsx` only, matching the module-structure
    // convention in CLAUDE.md. The default `*.test.*`/`*.spec.*` patterns are
    // deliberately absent: leaving them in let an off-convention file be
    // written and still run green, which is how src/App.test.tsx survived.
    include: ["**/tests.[jt]s?(x)"],
    // Setting exclude replaces the default, so node_modules is restated. The
    // other entry keeps checkouts under .claude/worktrees from running twice.
    exclude: ["**/node_modules/**", "**/.claude/**"],
  },
});
