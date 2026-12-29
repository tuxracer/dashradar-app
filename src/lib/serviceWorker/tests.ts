import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isPageStale,
  registerServiceWorker,
  waitForServiceWorkerControl,
  waitForUpdateSettled,
} from "@/lib/serviceWorker";

const makeServiceWorker = (controller: unknown) => {
  const listeners = new Set<() => void>();
  return {
    controller,
    addEventListener: (_type: string, listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      listeners.delete(listener);
    },
    dispatch: () => {
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.head.innerHTML = "";
});

describe("waitForServiceWorkerControl", () => {
  it("resolves immediately when service workers are unsupported", async () => {
    vi.stubGlobal("navigator", {});
    await expect(waitForServiceWorkerControl(10_000)).resolves.toBeUndefined();
  });

  it("resolves immediately when a controller is already set", async () => {
    vi.stubGlobal("navigator", { serviceWorker: makeServiceWorker({}) });
    await expect(waitForServiceWorkerControl(10_000)).resolves.toBeUndefined();
  });

  it("resolves after a controllerchange when initially uncontrolled", async () => {
    const serviceWorker = makeServiceWorker(null);
    vi.stubGlobal("navigator", { serviceWorker });
    const controlled = waitForServiceWorkerControl(10_000);
    serviceWorker.dispatch();
    await expect(controlled).resolves.toBeUndefined();
  });

  it("resolves via the timeout when no controllerchange fires", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", { serviceWorker: makeServiceWorker(null) });
    const controlled = waitForServiceWorkerControl(3_000);
    vi.advanceTimersByTime(3_000);
    await expect(controlled).resolves.toBeUndefined();
  });
});

/** A pending worker whose install a test can advance or kill. */
const makePendingWorker = (state = "installing") => {
  const listeners = new Set<() => void>();
  return {
    state,
    addEventListener: (_type: string, listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      listeners.delete(listener);
    },
    setState(next: string) {
      this.state = next;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
};

type FakeRegistration = {
  installing: ReturnType<typeof makePendingWorker> | null;
  waiting: ReturnType<typeof makePendingWorker> | null;
  update: () => Promise<void>;
};

const makeRegistration = (
  overrides: Partial<FakeRegistration> = {},
): FakeRegistration => ({
  installing: null,
  waiting: null,
  update: () => Promise.resolve(),
  ...overrides,
});

const stubControlledPage = (registration: FakeRegistration | undefined) => {
  const serviceWorker = {
    ...makeServiceWorker({}),
    getRegistration: () => Promise.resolve(registration),
  };
  vi.stubGlobal("navigator", { serviceWorker });
  return serviceWorker;
};

/** Stamps the running page as `running` and the precached shell as `cached`. */
const stubBuilds = (running: string, cached: string) => {
  document.head.innerHTML = `<meta name="version" content="${running}" />`;
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response(
          `<html><head><meta name="version" content="${cached}" /></head></html>`,
        ),
      ),
    ),
  );
};

/** Lets the stale check's fetch and parse run to completion. */
const flush = () => new Promise((resolve) => setTimeout(resolve));

const TIMEOUTS = { checkTimeoutMs: 5_000, pendingTimeoutMs: 20_000 };

describe("waitForUpdateSettled", () => {
  it("skips the check entirely when service workers are unsupported", async () => {
    vi.stubGlobal("navigator", {});
    await expect(waitForUpdateSettled(TIMEOUTS)).resolves.toBe("no-controller");
  });

  it("skips the check when no worker controls the page", async () => {
    vi.stubGlobal("navigator", { serviceWorker: { controller: null } });
    await expect(waitForUpdateSettled(TIMEOUTS)).resolves.toBe("no-controller");
  });

  it("resolves current when the check finds nothing new", async () => {
    const update = vi.fn(() => Promise.resolve());
    stubControlledPage(makeRegistration({ update }));
    await expect(waitForUpdateSettled(TIMEOUTS)).resolves.toBe("current");
    expect(update).toHaveBeenCalled();
  });

  it("proceeds when the update check itself fails", async () => {
    stubControlledPage(
      makeRegistration({ update: () => Promise.reject(new Error("offline")) }),
    );
    await expect(waitForUpdateSettled(TIMEOUTS)).resolves.toBe("check-failed");
  });

  it("proceeds when a controlled page somehow has no registration", async () => {
    stubControlledPage(undefined);
    await expect(waitForUpdateSettled(TIMEOUTS)).resolves.toBe("check-failed");
  });

  it("gives up on a check that hangs past its bound", async () => {
    vi.useFakeTimers();
    stubControlledPage(
      makeRegistration({ update: () => new Promise(() => {}) }),
    );
    const settled = waitForUpdateSettled(TIMEOUTS);
    await vi.advanceTimersByTimeAsync(TIMEOUTS.checkTimeoutMs);
    await expect(settled).resolves.toBe("check-timeout");
  });

  it("skips the network ask when an update is already installing", async () => {
    const update = vi.fn(() => Promise.resolve());
    const worker = makePendingWorker();
    stubControlledPage(makeRegistration({ installing: worker, update }));
    const settled = waitForUpdateSettled(TIMEOUTS);
    await Promise.resolve();
    worker.setState("redundant");
    await expect(settled).resolves.toBe("install-failed");
    expect(update).not.toHaveBeenCalled();
  });

  it("stops holding when a pending install dies, since no reload is coming", async () => {
    const worker = makePendingWorker();
    const registration = makeRegistration({
      update: () => {
        registration.installing = worker;
        return Promise.resolve();
      },
    });
    stubControlledPage(registration);
    const settled = waitForUpdateSettled(TIMEOUTS);
    // A macrotask so the hold is reached and its statechange listener is on.
    await new Promise((resolve) => setTimeout(resolve));
    worker.setState("redundant");
    await expect(settled).resolves.toBe("install-failed");
  });

  it("gives up holding for an install that outlives its bound", async () => {
    vi.useFakeTimers();
    stubControlledPage(makeRegistration({ installing: makePendingWorker() }));
    const settled = waitForUpdateSettled(TIMEOUTS);
    await vi.advanceTimersByTimeAsync(TIMEOUTS.pendingTimeoutMs);
    await expect(settled).resolves.toBe("pending-timeout");
  });

  it("stops holding when the update takes over a page already on its build", async () => {
    stubBuilds("new", "new");
    const serviceWorker = stubControlledPage(
      makeRegistration({ installing: makePendingWorker() }),
    );
    const settled = waitForUpdateSettled(TIMEOUTS);
    await flush();
    serviceWorker.dispatch();
    await expect(settled).resolves.toBe("current");
  });

  it("keeps holding when the update takes over a page on the old build", async () => {
    vi.useFakeTimers();
    stubBuilds("old", "new");
    const serviceWorker = stubControlledPage(
      makeRegistration({ installing: makePendingWorker() }),
    );
    const settled = waitForUpdateSettled(TIMEOUTS);
    await vi.advanceTimersByTimeAsync(0);
    serviceWorker.dispatch();
    await vi.advanceTimersByTimeAsync(TIMEOUTS.pendingTimeoutMs);
    await expect(settled).resolves.toBe("pending-timeout");
  });
});

describe("isPageStale", () => {
  it("is false when the worker holds the build the page is running", async () => {
    stubBuilds("abc", "abc");
    await expect(isPageStale()).resolves.toBe(false);
  });

  it("is true when the worker holds a different build", async () => {
    stubBuilds("abc", "def");
    await expect(isPageStale()).resolves.toBe(true);
  });

  it("is true when the shell cannot be read", async () => {
    stubBuilds("abc", "abc");
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("offline"))),
    );
    await expect(isPageStale()).resolves.toBe(true);
  });

  it("is true when the page carries no build of its own to compare", async () => {
    stubBuilds("abc", "abc");
    document.head.innerHTML = "";
    await expect(isPageStale()).resolves.toBe(true);
  });
});

describe("registerServiceWorker", () => {
  const stubContainer = (controller: unknown) => {
    const serviceWorker = {
      ...makeServiceWorker(controller),
      register: vi.fn(() => Promise.resolve()),
    };
    vi.stubGlobal("navigator", { serviceWorker });
    return serviceWorker;
  };

  it("reloads when an update takes over a page on the old build", async () => {
    stubBuilds("old", "new");
    const serviceWorker = stubContainer({});
    const reload = vi.fn();
    registerServiceWorker(reload);
    serviceWorker.dispatch();
    await flush();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("leaves a page alone when it already runs the build that took over", async () => {
    stubBuilds("new", "new");
    const serviceWorker = stubContainer({});
    const reload = vi.fn();
    registerServiceWorker(reload);
    serviceWorker.dispatch();
    await flush();
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not reload when the first worker claims the page", async () => {
    stubBuilds("old", "new");
    const serviceWorker = stubContainer(null);
    const reload = vi.fn();
    registerServiceWorker(reload);
    serviceWorker.dispatch();
    await flush();
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads for an update that follows the first claim", async () => {
    stubBuilds("old", "new");
    const serviceWorker = stubContainer(null);
    const reload = vi.fn();
    registerServiceWorker(reload);
    serviceWorker.dispatch();
    serviceWorker.dispatch();
    await flush();
    expect(reload).toHaveBeenCalledOnce();
  });
});
