/**
 * The two constants Vite injects at build time, which the app's modules read at
 * import. Must be the first import of the entry point, before anything under
 * `@/` loads.
 */
Object.assign(globalThis, {
  __APP_VERSION__: "replay",
  __COMMIT_SHA__: "replay",
});
