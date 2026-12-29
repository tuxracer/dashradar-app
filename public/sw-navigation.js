/**
 * Page loads ask the network first, so an online launch opens on the newest
 * build instead of the precached one. The generated service worker imports this
 * file before it registers its own routes, which is what lets this listener
 * answer a navigation ahead of the precache.
 */

/**
 * How long a page load waits on the network before opening the precached copy.
 * It only costs anything on a connection that is up but not answering.
 */
const NAVIGATION_NETWORK_TIMEOUT_MS = 3_000;

/** The precached app shell, whatever revision query Workbox stored it under. */
const cachedShell = () => caches.match("/index.html", { ignoreSearch: true });

/**
 * Only a plain 200 counts as the app. A redirect (a captive portal) or an error
 * page must fall back to the precached copy instead of replacing it.
 */
const freshShell = (request) =>
  fetch(request).then(
    (response) => (response.ok ? response : undefined),
    () => undefined,
  );

const answerNavigation = async (request) => {
  const network = freshShell(request);
  const timedOut = new Promise((resolve) => {
    setTimeout(resolve, NAVIGATION_NETWORK_TIMEOUT_MS);
  });
  const fresh = await Promise.race([network, timedOut]);
  if (fresh) {
    return fresh;
  }
  return (await cachedShell()) ?? (await network) ?? Response.error();
};

self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") {
    return;
  }
  // Workbox's own listener would answer the same request from the precache.
  event.stopImmediatePropagation();
  event.respondWith(answerNavigation(event.request));
});
