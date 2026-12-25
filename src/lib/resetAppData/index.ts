/**
 * Empties both web storages, the install id included, so a reset device reports
 * as a new one. sessionStorage goes too although nothing writes to it, since a
 * reset that leaves a dependency's key behind is not a reset.
 */
const clearWebStorage = (): void => {
  try {
    window.localStorage.clear();
  } catch {
    // Storage unavailable (private mode / quota); nothing to clear.
  }
  try {
    window.sessionStorage.clear();
  } catch {
    // Storage unavailable (private mode / quota); nothing to clear.
  }
};

/**
 * Deletes every Cache Storage bucket, by key rather than by name so a cache this
 * build no longer knows about still goes.
 */
const clearCacheStorage = async (): Promise<void> => {
  if (!("caches" in window)) {
    return;
  }
  const keys = await caches.keys();
  await Promise.allSettled(keys.map((key) => caches.delete(key)));
};

/**
 * Deletes every IndexedDB database this origin owns. The app keeps only its
 * queue of frames waiting to upload there, but onnxruntime-web and the
 * browser's PWA plumbing can add their own. A no-op on
 * older WebKit, where `databases()` does not exist to enumerate them.
 */
const clearIndexedDatabases = async (): Promise<void> => {
  if (!window.indexedDB?.databases) {
    return;
  }
  const databases = await window.indexedDB.databases();
  await Promise.allSettled(
    databases.map(
      ({ name }) =>
        new Promise<void>((resolve, reject) => {
          if (!name) {
            resolve();
            return;
          }
          const request = window.indexedDB.deleteDatabase(name);
          request.onsuccess = () => resolve();
          request.onblocked = () => resolve();
          request.onerror = () => reject(request.error);
        }),
    ),
  );
};

/**
 * Unregisters every service worker registration for this scope, so the reload
 * that follows fetches the app fresh from the network instead of being served
 * the precache the previous worker still controls.
 */
const unregisterServiceWorkers = async (): Promise<void> => {
  if (!("serviceWorker" in navigator)) {
    return;
  }
  const registrations = await navigator.serviceWorker.getRegistrations();
  await Promise.allSettled(
    registrations.map((registration) => registration.unregister()),
  );
};

/**
 * Wipes every client-side store this origin owns, back to a first-run state. The
 * steps are isolated, so one store rejecting cannot strand the rest half-cleared;
 * resolving means the pass ran, not that every store was writable. Reloading is
 * the caller's job and must follow this.
 */
export const resetAppData = async (): Promise<void> => {
  clearWebStorage();
  await Promise.allSettled([
    clearCacheStorage(),
    clearIndexedDatabases(),
    unregisterServiceWorkers(),
  ]);
};
