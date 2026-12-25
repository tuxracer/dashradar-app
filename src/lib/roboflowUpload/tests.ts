import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedCapture } from "@/lib/detectionSaver";
import {
  buildVocAnnotation,
  createRoboflowUploader,
  parseRoboflowProject,
  UPLOAD_RETRY_DELAY_MS,
  VERDICT_OFFER_MS,
} from "./index";
import type { QueuedSample, RoboflowTarget, SampleStore } from "./index";

const TARGET: RoboflowTarget = {
  workspace: "ws",
  project: "proj",
  apiKey: "KEY",
};

const saved = (
  name: string,
  trigger: "detection" | "manual" = "detection",
): SavedCapture => ({
  name,
  image: new Blob(["jpeg"], { type: "image/jpeg" }),
  capture: {
    trigger,
    image: new Blob(["jpeg"]),
    zoom: 1,
    confidenceThreshold: 0.7,
    model: "model",
    detections:
      trigger === "manual"
        ? []
        : [
            {
              label: "vehicle",
              rawLabel: "police-suv",
              score: 0.9,
              box: { xmin: 0.25, ymin: 0.5, xmax: 0.75, ymax: 1.2 },
            },
          ],
  },
});

const memoryStore = (): SampleStore & {
  samples: Map<string, QueuedSample>;
} => {
  const samples = new Map<string, QueuedSample>();
  return {
    samples,
    put: async (sample) => {
      samples.set(sample.id, sample);
    },
    remove: async (id) => {
      samples.delete(id);
    },
    list: async () => [...samples.values()],
  };
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const harness = (respond: (url: URL, init: RequestInit) => Response) => {
  const store = memoryStore();
  const calls: { url: URL; init: RequestInit }[] = [];
  const fetchFn = vi.fn(async (url: URL, init: RequestInit) => {
    calls.push({ url, init });
    return respond(url, init);
  });
  const uploader = createRoboflowUploader({
    store,
    fetchFn: fetchFn as unknown as typeof fetch,
    measure: async () => ({ width: 200, height: 100 }),
  });
  return { store, calls, uploader };
};

const ok = (url: URL) =>
  url.pathname.endsWith("/upload")
    ? json({ success: true, id: "img1" })
    : json({ success: true });

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("parseRoboflowProject", () => {
  it("reads both a slug pair and a pasted project address", () => {
    expect(parseRoboflowProject(" ws/proj ")).toEqual({
      workspace: "ws",
      project: "proj",
    });
    expect(
      parseRoboflowProject("https://app.roboflow.com/ws/proj/upload?x=1"),
    ).toEqual({ workspace: "ws", project: "proj" });
  });

  it("is undefined until both parts are there", () => {
    expect(parseRoboflowProject("")).toBeUndefined();
    expect(parseRoboflowProject("ws")).toBeUndefined();
    expect(parseRoboflowProject("ws/pr oj")).toBeUndefined();
  });
});

describe("buildVocAnnotation", () => {
  it("writes boxes in pixels, clamped to the frame, under the raw class", () => {
    const xml = buildVocAnnotation(
      "a.jpg",
      { width: 200, height: 100 },
      saved("a.jpg").capture.detections,
    );
    expect(xml).toContain("<name>police-suv</name>");
    expect(xml).toContain(
      "<xmin>50</xmin><ymin>50</ymin><xmax>150</xmax><ymax>100</ymax>",
    );
  });

  it("names no objects for an empty frame", () => {
    expect(
      buildVocAnnotation("a.jpg", { width: 200, height: 100 }, []),
    ).not.toContain("<object>");
  });
});

describe("createRoboflowUploader", () => {
  it("declines frames while uploads are off", () => {
    const { uploader, store } = harness(ok);
    expect(uploader.accept(saved("a.jpg"))).toBe(false);
    expect(store.samples.size).toBe(0);
  });

  it("uploads a hand-saved frame unlabeled, with the key in a header", async () => {
    const { uploader, calls, store } = harness(ok);
    uploader.setTarget(TARGET);
    expect(uploader.accept(saved("a-manual.jpg", "manual"))).toBe(true);
    await settle();
    expect(calls).toHaveLength(1);
    const [{ url, init }] = calls;
    expect(url.pathname).toBe("/ws/proj/upload");
    expect(url.search).not.toContain("KEY");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer KEY");
    expect(url.searchParams.getAll("tag")).toContain("manual");
    expect(store.samples.size).toBe(0);
    expect(uploader.getSnapshot().uploaded).toBe(1);
  });

  it("holds a detection for a verdict, then sends the model's boxes on a thumbs up", async () => {
    const { uploader, calls } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    await settle();
    expect(calls).toHaveLength(0);
    expect(uploader.getSnapshot().awaitingVerdict).toBe(1);

    uploader.resolve("correct");
    await settle();
    expect(uploader.getSnapshot().awaitingVerdict).toBe(0);
    expect(calls.map(({ url }) => url.pathname)).toEqual([
      "/ws/proj/upload",
      "/ws/proj/annotate/img1",
    ]);
    const body = JSON.parse(String(calls[1].init.body)) as {
      annotationFile: string;
    };
    expect(body.annotationFile).toContain("<object>");
  });

  it("sends an empty annotation for every waiting frame on a thumbs down", async () => {
    const { uploader, calls } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.accept(saved("b.jpg"));
    uploader.resolve("wrong");
    await settle();
    const annotations = calls.filter(({ url }) =>
      url.pathname.includes("/annotate/"),
    );
    expect(annotations).toHaveLength(2);
    for (const { init } of annotations) {
      expect(String(init.body)).not.toContain("<object>");
    }
  });

  it("uploads an unanswered detection unlabeled once the offer runs out", async () => {
    const { uploader, calls } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    await vi.advanceTimersByTimeAsync(VERDICT_OFFER_MS);
    expect(calls.map(({ url }) => url.pathname)).toEqual(["/ws/proj/upload"]);
    expect(uploader.getSnapshot().awaitingVerdict).toBe(0);
  });

  it("keeps a frame through a dead zone and sends it when retried", async () => {
    let online = false;
    const { uploader, store, calls } = harness((url) => {
      if (!online) {
        throw new TypeError("Failed to fetch");
      }
      return ok(url);
    });
    uploader.setTarget(TARGET);
    uploader.accept(saved("a-manual.jpg", "manual"));
    await settle();
    expect(store.samples.size).toBe(1);
    expect(uploader.getSnapshot().failure).toBe("offline");

    online = true;
    await vi.advanceTimersByTimeAsync(UPLOAD_RETRY_DELAY_MS);
    expect(store.samples.size).toBe(0);
    expect(calls).toHaveLength(2);
    expect(uploader.getSnapshot().failure).toBeUndefined();
  });

  it("does not send the picture again when only the annotation failed", async () => {
    let annotateWorks = false;
    const { uploader, store, calls } = harness((url) =>
      url.pathname.includes("/annotate/") && !annotateWorks
        ? json({}, 503)
        : ok(url),
    );
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.resolve("wrong");
    await settle();
    expect(store.samples.size).toBe(1);

    annotateWorks = true;
    uploader.flush();
    await settle();
    expect(store.samples.size).toBe(0);
    expect(
      calls.filter(({ url }) => url.pathname.endsWith("/upload")),
    ).toHaveLength(1);
  });

  it("stops on a refused key and keeps the queue", async () => {
    const { uploader, store, calls } = harness(() => json({}, 401));
    uploader.setTarget(TARGET);
    uploader.accept(saved("a-manual.jpg", "manual"));
    uploader.accept(saved("b-manual.jpg", "manual"));
    await settle();
    await vi.advanceTimersByTimeAsync(UPLOAD_RETRY_DELAY_MS);
    expect(uploader.getSnapshot().failure).toBe("unauthorized");
    expect(store.samples.size).toBe(2);
    expect(calls.length).toBeLessThanOrEqual(2);
  });

  it("drops a frame Roboflow will never take so the next one gets through", async () => {
    const { uploader, store } = harness((url, init) =>
      (init.body as FormData).get("name") === "a-manual.jpg"
        ? json({}, 413)
        : ok(url),
    );
    uploader.setTarget(TARGET);
    uploader.accept(saved("a-manual.jpg", "manual"));
    uploader.accept(saved("b-manual.jpg", "manual"));
    await settle();
    expect(store.samples.size).toBe(0);
    expect(uploader.getSnapshot().uploaded).toBe(1);
  });

  it("queues what was waiting for a verdict when uploads go off, and sends nothing", async () => {
    const { uploader, store, calls } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.setTarget(undefined);
    await settle();
    expect(store.samples.size).toBe(1);
    expect(calls).toHaveLength(0);
  });
});
