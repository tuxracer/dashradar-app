import { SERVICE_WORKER_URL, SHELL_URL, VERSION_META_SELECTOR } from "./consts";
import type { UpdateSettledResult } from "./types";

export * from "./consts";
export * from "./types";

/**
 * Resolves when a service worker controls the page, or after `timeoutMs`. On a
 * first visit the detection worker can start fetching the model before Workbox
 * takes control, bypassing the runtime caches; the timeout keeps startup from
 * stalling if control never arrives.
 */
export const waitForServiceWorkerControl = (
  timeoutMs: number,
): Promise<void> => {
  if (!("serviceWorker" in navigator)) {
    return Promise.resolve();
  }
  if (navigator.serviceWorker.controller) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const cleanup = () => {
      navigator.serviceWorker.removeEventListener("controllerchange", onChange);
      window.clearTimeout(timer);
    };
    const onChange = () => {
      cleanup();
      resolve();
    };
    const timer = window.setTimeout(() => {
      cleanup();
      resolve();
    }, timeoutMs);
    navigator.serviceWorker.addEventListener("controllerchange", onChange);
  });
};

/** The commit a document was built from, off the meta tag the build stamps. */
const buildOf = (root: ParentNode): string | null =>
  root.querySelector(VERSION_META_SELECTOR)?.getAttribute("content") ?? null;

/**
 * Whether the service worker in control holds a different build from the one
 * this page is running. A page load asks the network first, so a page is often
 * already on the build a new worker brings, and reloading it would only flash
 * the screen. Every failure answers true, which is the reload that used to be
 * unconditional.
 */
export const isPageStale = async (): Promise<boolean> => {
  const running = buildOf(document);
  if (!running) {
    return true;
  }
  try {
    // Not a navigation, so the worker answers it from its precache.
    const response = await fetch(SHELL_URL);
    if (!response.ok) {
      return true;
    }
    const shell = new DOMParser().parseFromString(
      await response.text(),
      "text/html",
    );
    return buildOf(shell) !== running;
  } catch {
    return true;
  }
};

/**
 * Registers the service worker and reloads when a new one takes over a page
 * still running the build it replaced. The worker skips waiting and claims its
 * pages, so `controllerchange` is the moment an update lands.
 */
export const registerServiceWorker = (
  reload: () => void = () => window.location.reload(),
): void => {
  if (!("serviceWorker" in navigator)) {
    return;
  }
  const container = navigator.serviceWorker;
  // The first worker to control a page replaces nothing.
  let controlled = !!container.controller;
  container.addEventListener("controllerchange", () => {
    if (!controlled) {
      controlled = true;
      return;
    }
    void isPageStale().then((stale) => {
      if (stale) {
        reload();
      }
    });
  });

  const register = () => {
    void container.register(SERVICE_WORKER_URL).catch(() => {});
  };
  // After load, so a first visit's precache does not compete with its own page.
  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register, { once: true });
  }
};

const TIMED_OUT = Symbol("timed-out");

/** Resolves to `TIMED_OUT` if `promise` has not settled within `timeoutMs`. */
const raceTimeout = <T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T | typeof TIMED_OUT> =>
  new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => resolve(TIMED_OUT), timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (reason: unknown) => {
        window.clearTimeout(timer);
        reject(reason instanceof Error ? reason : new Error(String(reason)));
      },
    );
  });

/**
 * Resolves once this launch's update question is settled, so acquiring the camera
 * cannot collide with an update reload. iOS re-prompts for the camera every
 * launch of an installed web app, and the silent reload lands seconds after that
 * prompt is answered, prompting again.
 *
 * Every resolved value means "go ahead", including every failure path, so the
 * worst outcome is the old double prompt rather than a stalled startup.
 */
export const waitForUpdateSettled = async ({
  checkTimeoutMs,
  pendingTimeoutMs,
}: {
  checkTimeoutMs: number;
  pendingTimeoutMs: number;
}): Promise<UpdateSettledResult> => {
  // No controlling worker means no previous build an update could replace: a
  // first visit, a dev server (which registers no worker), or a browser
  // without service workers at all.
  const container =
    "serviceWorker" in navigator ? navigator.serviceWorker : undefined;
  if (!container?.controller) {
    return "no-controller";
  }

  let registration: ServiceWorkerRegistration | undefined;
  try {
    const found = await raceTimeout(
      container.getRegistration(),
      checkTimeoutMs,
    );
    if (found === TIMED_OUT) {
      return "check-timeout";
    }
    registration = found;
  } catch {
    return "check-failed";
  }
  if (!registration) {
    return "check-failed";
  }

  // registerSW's own registration pass may already have found the update; only
  // ask the network when nothing is pending yet. The explicit update() is what
  // gives a definite "nothing new" verdict, which no event announces.
  if (!registration.installing && !registration.waiting) {
    try {
      const checked = await raceTimeout(registration.update(), checkTimeoutMs);
      if (checked === TIMED_OUT) {
        return "check-timeout";
      }
    } catch {
      return "check-failed";
    }
  }
  const worker = registration.installing ?? registration.waiting;
  if (!worker) {
    return "current";
  }

  // An update is installing. A page on the build it replaces is reloaded when
  // it takes over; hold for that, resolving only if no reload is coming (the
  // install died, or this page already runs the new build) or the install
  // drags past the promised bound.
  return new Promise<UpdateSettledResult>((resolve) => {
    const settle = (result: UpdateSettledResult) => {
      window.clearTimeout(timer);
      worker.removeEventListener("statechange", onStateChange);
      container.removeEventListener("controllerchange", onControllerChange);
      resolve(result);
    };
    const onControllerChange = () => {
      void isPageStale().then((stale) => {
        if (!stale) {
          settle("current");
        }
      });
    };
    const onStateChange = () => {
      if (worker.state === "redundant") {
        settle("install-failed");
      }
    };
    const timer = window.setTimeout(
      () => settle("pending-timeout"),
      pendingTimeoutMs,
    );
    worker.addEventListener("statechange", onStateChange);
    container.addEventListener("controllerchange", onControllerChange);
    // The install may already have died before the listener attached.
    onStateChange();
  });
};

/**
 * Fire-and-forget request for persistent storage so the browser is less likely
 * to evict the runtime caches between visits, especially the large model
 * weights. Guarded for browsers without the Storage API; rejection is swallowed
 * because the request is best-effort and its result is not awaited.
 */
export const requestPersistentStorage = (): void => {
  void navigator.storage?.persist?.()?.catch?.(() => {});
};
