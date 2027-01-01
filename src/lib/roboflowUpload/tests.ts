import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedCapture } from "@/lib/detectionSaver";
import {
  drawnLooks,
  importSquares,
  isMissing,
  buildVocAnnotation,
  createRoboflowUploader,
  offerCutoutRegion,
  parseRoboflowProject,
  UPLOAD_QUEUE_MAX,
  UPLOAD_RETRY_DELAY_MS,
  VERDICT_PENDING_MAX,
  VERDICT_OFFER_MS,
} from "./index";
import type {
  LoggedOriginal,
  QueuedSample,
  RoboflowTarget,
  SampleStore,
  UploadLog,
  UploadLogEntry,
} from "./index";

const TARGET: RoboflowTarget = {
  workspace: "ws",
  project: "proj",
  apiKey: "KEY",
};

const saved = (
  name: string,
  trigger: SavedCapture["capture"]["trigger"] = "detection",
): SavedCapture => ({
  name,
  image: new Blob(["jpeg"], { type: "image/jpeg" }),
  capture: {
    trigger,
    image: new Blob(["jpeg"]),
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
    first: async () => samples.values().next().value,
    count: async () => samples.size,
  };
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const memoryLog = (): UploadLog & {
  entries: UploadLogEntry[];
  originals: Map<number, LoggedOriginal>;
} => {
  const held = new Map<number, UploadLogEntry>();
  const originals = new Map<number, LoggedOriginal>();
  let next = 1;
  return {
    get entries() {
      return [...held.values()];
    },
    originals,
    add: async (entry, original) => {
      held.set(next, { ...entry, original: original !== undefined });
      if (original) {
        originals.set(next, original);
      }
      next += 1;
    },
    remove: async (seq) => {
      held.delete(seq);
      originals.delete(seq);
    },
    rate: async (seq, rating, drawn) => {
      const entry = held.get(seq);
      if (entry) {
        held.set(seq, { ...entry, rating, drawn });
      }
    },
    original: async (seq) => originals.get(seq),
    find: async (imageId) => {
      const found = [...held].find(([, entry]) => entry.imageId === imageId);
      return found && { ...found[1], seq: found[0] };
    },
    missing: async (heldIds) =>
      [...held]
        .filter(([, entry]) => isMissing(entry, heldIds))
        .map(([seq]) => seq),
    named: async (prefix) =>
      [...held]
        .filter(([, entry]) => entry.name.startsWith(prefix))
        .map(([seq, { project, imageId }]) => ({ seq, project, imageId })),
    get: async (seq) => {
      const entry = held.get(seq);
      return entry && { ...entry, seq };
    },
    relocate: async (seq, project, imageId) => {
      const entry = held.get(seq);
      if (entry) {
        held.set(seq, { ...entry, project, imageId });
      }
    },
    list: async (limit) => ({
      entries: [...held]
        .map(([seq, entry]) => ({ ...entry, seq }))
        .reverse()
        .slice(0, limit),
      total: held.size,
    }),
  };
};

const harness = (
  respond: (url: URL, init: RequestInit) => Response,
  brokenLog?: UploadLog,
  /** The kept picture's size in pixels, for tests of what is cut from it. */
  pictureSide = 100,
) => {
  const log = memoryLog();
  const store = memoryStore();
  const calls: { url: URL; init: RequestInit }[] = [];
  const fetchFn = vi.fn(async (url: URL, init: RequestInit) => {
    calls.push({ url, init });
    return respond(url, init);
  });
  const uploader = createRoboflowUploader({
    store,
    log: brokenLog ?? log,
    fetchFn: fetchFn as unknown as typeof fetch,
    // A 200x100 frame scanned at 1x: the centered 100px square.
    crop: async () => ({
      image: new Blob(["square"], { type: "image/jpeg" }),
      frame: { width: 200, height: 100 },
      region: { sx: 50, sy: 0, side: 100 },
    }),
    thumbnail: async () => new Blob(["thumb"], { type: "image/jpeg" }),
    measure: async () => ({ width: pictureSide, height: pictureSide }),
  });
  uploader.setAsking(true);
  return { store, calls, uploader, log };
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
  const square = {
    frame: { width: 200, height: 100 },
    region: { sx: 50, sy: 0, side: 100 },
  };

  it("moves boxes into the square, clipped to it, under the raw class", () => {
    const xml = buildVocAnnotation(
      "a.jpg",
      square,
      saved("a.jpg").capture.detections,
    );
    expect(xml).toContain("<width>100</width><height>100</height>");
    expect(xml).toContain("<name>police-suv</name>");
    // Frame pixels 50..150 by 50..120 become square pixels 0..100 by 50..100.
    expect(xml).toContain(
      "<xmin>0</xmin><ymin>50</ymin><xmax>100</xmax><ymax>100</ymax>",
    );
  });

  it("drops a box that lies outside the square", () => {
    const xml = buildVocAnnotation("a.jpg", square, [
      {
        label: "vehicle",
        score: 0.9,
        box: { xmin: 0, ymin: 0.2, xmax: 0.2, ymax: 0.6 },
      },
    ]);
    expect(xml).not.toContain("<object>");
  });

  it("names no objects for an empty frame", () => {
    expect(buildVocAnnotation("a.jpg", square, [])).not.toContain("<object>");
  });
});

describe("createRoboflowUploader", () => {
  it("declines frames while uploads are off", () => {
    const { uploader, store } = harness(ok);
    expect(uploader.accept(saved("a.jpg"))).toBe(false);
    expect(store.samples.size).toBe(0);
  });

  it("holds a hand-saved frame in the log and sends nothing", async () => {
    const { uploader, calls, store, log } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.setAsking(false);
    expect(uploader.accept(saved("a-manual.jpg", "manual"))).toBe(true);
    await settle();
    expect(calls).toHaveLength(0);
    expect(store.samples.size).toBe(0);
    expect(log.entries).toMatchObject([
      { name: "a-manual.jpg", outcome: "held", rating: "unrated" },
    ]);
    expect(log.entries[0].imageId).toBeUndefined();
    // Kept as the square it will be sent as.
    const [kept] = [...log.originals.values()];
    expect(await kept.image.text()).toBe("square");
    expect(kept.tags).toContain("manual");
  });

  it("sends a frame cut to its square, with the key in a header", async () => {
    const { uploader, calls, store } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.resolve("wrong");
    await settle();
    const [{ url, init }] = calls;
    expect(url.pathname).toBe("/ws/proj/upload");
    expect(url.search).not.toContain("KEY");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer KEY");
    expect(store.samples.size).toBe(0);
    expect(uploader.getSnapshot().uploaded).toBe(1);
    const file = (init.body as FormData).get("file") as File;
    expect(await file.text()).toBe("square");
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
    expect(uploader.getSnapshot().landed).toEqual({
      correct: 1,
      wrong: 0,
      unrated: 0,
      drawn: 0,
    });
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

  it("offers the newest waiting frame as the picture until the verdict is in", async () => {
    const { uploader } = harness(ok);
    uploader.setTarget(TARGET);
    const first = saved("a.jpg");
    const second = saved("b.jpg");
    uploader.accept(first);
    expect(uploader.getSnapshot().offered).toBe(first.capture);
    uploader.accept(second);
    expect(uploader.getSnapshot().offered).toBe(second.capture);
    uploader.resolve("wrong");
    expect(uploader.getSnapshot().offered).toBeUndefined();
  });

  it("sends nothing for a question that is cancelled, then or when its time would have run out", async () => {
    const { uploader, store, calls } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.accept(saved("b.jpg"));
    uploader.discard();
    expect(uploader.getSnapshot()).toMatchObject({ awaitingVerdict: 0 });
    expect(uploader.getSnapshot().offered).toBeUndefined();
    await vi.advanceTimersByTimeAsync(VERDICT_OFFER_MS);
    await settle();
    expect(store.samples.size).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("stops offering a picture once the offer runs out", async () => {
    const { uploader } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    await vi.advanceTimersByTimeAsync(VERDICT_OFFER_MS);
    expect(uploader.getSnapshot().offered).toBeUndefined();
  });

  it("sends no more frames under one answer than the question can hold", async () => {
    const { uploader, calls } = harness(ok);
    uploader.setTarget(TARGET);
    for (let frame = 0; frame < VERDICT_PENDING_MAX + 2; frame += 1) {
      uploader.accept(saved(`${frame}.jpg`));
    }
    uploader.resolve("correct");
    await settle();
    const uploads = calls.filter(({ url }) => url.pathname.endsWith("/upload"));
    expect(uploads).toHaveLength(VERDICT_PENDING_MAX);
    for (const { url } of uploads) {
      expect(url.searchParams.getAll("tag")).toContain("correct");
    }
  });

  it("sends a rejected look unlabeled and unasked, and lets it be rated later", async () => {
    const { uploader, calls } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("r.jpg", "rejected"));
    await settle();
    // No question: the driver is not asked about what the detector turned down.
    expect(uploader.getSnapshot().awaitingVerdict).toBe(0);
    // And no annotation, so silence cannot label a patrol vehicle as nothing.
    expect(calls.map(({ url }) => url.pathname)).toEqual(["/ws/proj/upload"]);
    expect(calls[0].url.searchParams.getAll("tag")).toEqual([
      "dashradar",
      "rejected",
    ]);
    const [entry] = (await uploader.readLog(1)).entries;
    expect(entry.rating).toBe("unrated");
    expect(await uploader.rate(entry, "correct")).toBe("rated");
    expect(calls.at(-1)?.url.pathname).toBe("/ws/proj/annotate/img1");
    expect(String(calls.at(-1)?.init.body)).toContain("<object>");
  });

  it("asks again as soon as a question closes unanswered", async () => {
    const { uploader } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    await vi.advanceTimersByTimeAsync(VERDICT_OFFER_MS);
    expect(uploader.getSnapshot().awaitingVerdict).toBe(0);
    uploader.accept(saved("b.jpg"));
    expect(uploader.getSnapshot().awaitingVerdict).toBe(1);
  });

  it("asks again as soon as a question is answered", async () => {
    const { uploader } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.resolve("correct");
    uploader.accept(saved("b.jpg"));
    expect(uploader.getSnapshot().awaitingVerdict).toBe(1);
  });

  it("asks about a detection whatever the glass is showing, and sends nothing unasked", async () => {
    const { uploader, calls, store } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.setAsking(false);
    uploader.accept(saved("a.jpg"));
    await settle();
    expect(uploader.getSnapshot().awaitingVerdict).toBe(1);
    expect(calls).toHaveLength(0);
    expect(store.samples.size).toBe(0);
    // Unanswered, it goes up as wrong like any other detection.
    await vi.advanceTimersByTimeAsync(VERDICT_OFFER_MS);
    expect(uploader.getSnapshot().landed).toMatchObject({
      wrong: 1,
      unrated: 0,
    });
  });

  it("keeps a detection's question up when asking stops", async () => {
    const { uploader, calls } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.setAsking(false);
    await settle();
    expect(uploader.getSnapshot().awaitingVerdict).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it("asks about a hand-saved frame too, right after a question", async () => {
    const { uploader, calls } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.resolve("wrong");
    await settle();
    calls.length = 0;

    uploader.accept(saved("hand.jpg", "manual"));
    await settle();
    expect(uploader.getSnapshot().awaitingVerdict).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it("holds a hand-saved frame, unsent, when the answer is to save it", async () => {
    const { uploader, calls, log } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("hand.jpg", "manual"));
    uploader.resolve("correct");
    await settle();
    expect(calls).toHaveLength(0);
    expect(log.entries).toMatchObject([{ name: "hand.jpg", outcome: "held" }]);
  });

  it("asks about hand-saved frames one at a time, oldest first", async () => {
    const { uploader, calls, log } = harness(ok);
    uploader.setTarget(TARGET);
    const left = saved("hand-1.jpg", "manual");
    const right = saved("hand-2.jpg", "manual");
    uploader.accept(left);
    uploader.accept(right);
    expect(uploader.getSnapshot().offered).toBe(left.capture);
    uploader.resolve("correct");
    // The answer covered the first alone, and the second is now asked about.
    expect(uploader.getSnapshot()).toMatchObject({
      awaitingVerdict: 1,
      offered: right.capture,
    });
    uploader.discard();
    await settle();
    expect(uploader.getSnapshot().awaitingVerdict).toBe(0);
    expect(log.entries.map(({ name }) => name)).toEqual(["hand-1.jpg"]);
    expect(calls).toHaveLength(0);
  });

  it("gives each hand-saved question its own full time to answer", async () => {
    const { uploader } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("hand-1.jpg", "manual"));
    uploader.accept(saved("hand-2.jpg", "manual"));
    await vi.advanceTimersByTimeAsync(VERDICT_OFFER_MS - 1);
    uploader.resolve("correct");
    await vi.advanceTimersByTimeAsync(VERDICT_OFFER_MS - 1);
    expect(uploader.getSnapshot().awaitingVerdict).toBe(1);
  });

  it("holds every hand-saved frame still waiting once nobody answers", async () => {
    const { uploader, log } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("hand-1.jpg", "manual"));
    uploader.accept(saved("hand-2.jpg", "manual"));
    await vi.advanceTimersByTimeAsync(VERDICT_OFFER_MS);
    expect(uploader.getSnapshot().awaitingVerdict).toBe(0);
    expect(log.entries.map(({ outcome }) => outcome)).toEqual(["held", "held"]);
  });

  it("marks a hand-saved frame as holding nothing on a thumbs down", async () => {
    const { uploader, calls } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("hand.jpg", "manual"));
    uploader.resolve("wrong");
    await settle();
    expect(calls.map(({ url }) => url.pathname)).toEqual([
      "/ws/proj/upload",
      "/ws/proj/annotate/img1",
    ]);
    expect(String(calls[1].init.body)).not.toContain("<object>");
  });

  it("holds an unanswered hand-saved frame, while a detection beside it goes wrong", async () => {
    const { uploader, calls, log } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.accept(saved("hand.jpg", "manual"));
    await vi.advanceTimersByTimeAsync(VERDICT_OFFER_MS);
    const uploads = calls.filter(({ url }) => url.pathname.endsWith("/upload"));
    const tagsOf = (name: string) =>
      uploads
        .find(({ init }) => (init.body as FormData).get("name") === name)
        ?.url.searchParams.getAll("tag");
    expect(tagsOf("a.jpg")).toContain("wrong");
    expect(tagsOf("hand.jpg")).toBeUndefined();
    expect(log.entries.find(({ name }) => name === "hand.jpg")?.outcome).toBe(
      "held",
    );
    expect(uploader.getSnapshot().landed).toEqual({
      correct: 0,
      wrong: 1,
      unrated: 0,
      drawn: 0,
    });
  });

  it("marks an unanswered detection wrong once the countdown runs out", async () => {
    const { uploader, calls } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    await vi.advanceTimersByTimeAsync(VERDICT_OFFER_MS);
    expect(uploader.getSnapshot().awaitingVerdict).toBe(0);
    expect(calls.map(({ url }) => url.pathname)).toEqual([
      "/ws/proj/upload",
      "/ws/proj/annotate/img1",
    ]);
    expect(calls[0].url.searchParams.getAll("tag")).toContain("wrong");
    expect(String(calls[1].init.body)).not.toContain("<object>");
  });

  it("restarts the countdown when another frame joins the question", async () => {
    const { uploader } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    const first = uploader.getSnapshot().offerEndsAt;
    await vi.advanceTimersByTimeAsync(VERDICT_OFFER_MS / 2);
    uploader.accept(saved("b.jpg"));
    const second = uploader.getSnapshot().offerEndsAt;
    expect(second).toBeGreaterThan(first ?? Infinity);
    // The published deadline is when the question actually closes.
    await vi.advanceTimersByTimeAsync((second ?? 0) - Date.now() - 1);
    expect(uploader.getSnapshot().awaitingVerdict).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(uploader.getSnapshot().awaitingVerdict).toBe(0);
    expect(uploader.getSnapshot().offerEndsAt).toBeUndefined();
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
    uploader.accept(saved("a.jpg"));
    uploader.resolve("wrong");
    await settle();
    expect(store.samples.size).toBe(1);
    expect(uploader.getSnapshot().failure).toBe("offline");

    online = true;
    await vi.advanceTimersByTimeAsync(UPLOAD_RETRY_DELAY_MS);
    expect(store.samples.size).toBe(0);
    // The attempt that failed, then the picture and its label.
    expect(calls).toHaveLength(3);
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
    uploader.accept(saved("a.jpg"));
    uploader.accept(saved("b.jpg"));
    uploader.resolve("wrong");
    await settle();
    await vi.advanceTimersByTimeAsync(UPLOAD_RETRY_DELAY_MS);
    expect(uploader.getSnapshot().failure).toBe("unauthorized");
    expect(store.samples.size).toBe(2);
    expect(calls.length).toBeLessThanOrEqual(2);
  });

  it("drops a frame Roboflow will never take so the next one gets through", async () => {
    const { uploader, store } = harness((url, init) =>
      url.pathname.endsWith("/upload") &&
      (init.body as FormData).get("name") === "a.jpg"
        ? json({}, 413)
        : ok(url),
    );
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.accept(saved("b.jpg"));
    uploader.resolve("wrong");
    await settle();
    expect(store.samples.size).toBe(0);
    expect(uploader.getSnapshot().uploaded).toBe(1);
  });

  it("logs each frame by how it ended, newest first", async () => {
    const { uploader } = harness((url, init) =>
      url.pathname.endsWith("/upload") &&
      (init.body as FormData).get("name") === "b.jpg"
        ? json({}, 413)
        : ok(url),
    );
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.resolve("wrong");
    await settle();
    uploader.accept(saved("b.jpg"));
    uploader.resolve("correct");
    await settle();
    const { entries, total } = await uploader.readLog(10);
    expect(total).toBe(2);
    expect(entries).toMatchObject([
      { name: "b.jpg", outcome: "refused", rating: "correct" },
      {
        name: "a.jpg",
        outcome: "uploaded",
        rating: "wrong",
        project: "ws/proj",
        imageId: "img1",
      },
    ]);
    expect(entries[0].imageId).toBeUndefined();
    expect(await entries[1].thumbnail?.text()).toBe("thumb");
  });

  // The harness frame is 200x100 with the middle 100px square cut out, so the
  // box's 0.25-0.75 across the frame is the square's whole width, and its
  // bottom edge at 1.2 is clipped to the square's.
  it("logs what the detector found as fractions of the picture sent, even on a thumbs down", async () => {
    const { uploader } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.resolve("wrong");
    await settle();
    const { entries } = await uploader.readLog(10);
    expect(entries[0].boxes).toEqual([
      { xmin: 0, xmax: 1, ymin: 0.5, ymax: 1 },
    ]);
  });

  it("logs the detector's highest score, and none for a frame with nothing detected", async () => {
    const { uploader, log } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.setAsking(false);
    uploader.accept(saved("a.jpg"));
    uploader.resolve("correct");
    uploader.accept(saved("hand.jpg", "manual"));
    await settle();
    const byName = (name: string) =>
      log.entries.find((entry) => entry.name === name);
    expect(byName("a.jpg")?.confidence).toBe(0.9);
    expect(byName("hand.jpg")?.confidence).toBeUndefined();
  });

  it("keeps the score through a changed rating", async () => {
    const { uploader, entry } = await uploadRated("wrong");
    await uploader.rate(entry, "correct");
    await settle();
    expect((await uploader.readLog(1)).entries[0].confidence).toBe(0.9);
  });

  it("logs nothing for a frame still waiting in the queue", async () => {
    const { uploader, log } = harness(() => json({}, 503));
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.resolve("wrong");
    await settle();
    expect(log.entries).toHaveLength(0);
  });

  it("keeps uploading when the log cannot be written", async () => {
    const { uploader, store } = harness(ok, {
      add: async () => {
        throw new Error("quota");
      },
      rate: async () => {
        throw new Error("quota");
      },
      find: async () => {
        throw new Error("quota");
      },
      missing: async () => {
        throw new Error("quota");
      },
      named: async () => {
        throw new Error("quota");
      },
      get: async () => {
        throw new Error("quota");
      },
      relocate: async () => {
        throw new Error("quota");
      },
      remove: async () => {
        throw new Error("quota");
      },
      original: async () => {
        throw new Error("quota");
      },
      list: async () => {
        throw new Error("quota");
      },
    });
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.accept(saved("b.jpg"));
    uploader.resolve("wrong");
    await settle();
    expect(store.samples.size).toBe(0);
    expect(uploader.getSnapshot().uploaded).toBe(2);
    expect(await uploader.readLog(10)).toEqual({ entries: [], total: 0 });
  });

  it("stops taking frames once the queue is full", async () => {
    const { uploader, store } = harness(() => json({}, 401));
    uploader.setTarget(TARGET);
    for (let index = 0; index <= UPLOAD_QUEUE_MAX; index += 1) {
      uploader.accept(saved(`${index}.jpg`));
      uploader.resolve("wrong");
      await settle();
    }
    expect(store.samples.size).toBe(UPLOAD_QUEUE_MAX);
  });

  const uploadUnrated = async () => {
    const built = harness(ok);
    built.uploader.setTarget(TARGET);
    // A detection only ever lands unrated by having its rating taken off.
    built.uploader.accept(saved("a.jpg"));
    built.uploader.resolve("wrong");
    await settle();
    const [rated] = (await built.uploader.readLog(1)).entries;
    await built.uploader.rate(rated, "unrated");
    await settle();
    built.calls.length = 0;
    const [entry] = (await built.uploader.readLog(1)).entries;
    return { ...built, entry };
  };

  it("rates an unrated detection afterwards with the model's boxes", async () => {
    const { uploader, calls, entry } = await uploadUnrated();
    expect(entry.rating).toBe("unrated");
    expect(await uploader.rate(entry, "correct")).toBe("rated");
    expect(calls.map(({ url }) => url.pathname)).toEqual([
      "/ws/proj/annotate/img1",
    ]);
    expect(String(calls[0].init.body)).toContain("<object>");
    const [after] = (await uploader.readLog(1)).entries;
    expect(after.rating).toBe("correct");
  });

  const uploadRated = async (verdict: "correct" | "wrong") => {
    let images = 0;
    const built = harness((url) => {
      if (url.pathname.endsWith("/upload")) {
        images += 1;
        return json({ success: true, id: `img${images}` });
      }
      return json({ success: true });
    });
    built.uploader.setTarget(TARGET);
    built.uploader.accept(saved("a.jpg"));
    built.uploader.resolve(verdict);
    await settle();
    built.calls.length = 0;
    const [entry] = (await built.uploader.readLog(1)).entries;
    return { ...built, entry };
  };

  it("changes a rating by deleting the frame and uploading it again", async () => {
    const { uploader, calls, entry } = await uploadRated("wrong");
    expect(await uploader.rate(entry, "correct")).toBe("requeued");
    await settle();
    // The delete comes first: uploaded while Roboflow still held the frame,
    // the new copy would be the one about to be deleted.
    expect(
      calls.map(({ url, init }) => `${init.method} ${url.pathname}`),
    ).toEqual([
      "DELETE /ws/proj/images",
      "POST /ws/proj/upload",
      "POST /ws/proj/annotate/img2",
    ]);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      images: ["img1"],
    });
    const tags = calls[1].url.searchParams.getAll("tag");
    expect(tags).toContain("correct");
    expect(tags).not.toContain("wrong");
    const file = (calls[1].init.body as FormData).get("file") as File;
    expect(await file.text()).toBe("square");
    expect(String(calls[2].init.body)).toContain("<object>");
    const { entries, total } = await uploader.readLog(10);
    expect(total).toBe(1);
    expect(entries[0]).toMatchObject({ rating: "correct", imageId: "img2" });
  });

  it("can change a rating more than once", async () => {
    const { uploader, entry } = await uploadRated("wrong");
    await uploader.rate(entry, "correct");
    await settle();
    const [again] = (await uploader.readLog(1)).entries;
    expect(await uploader.rate(again, "wrong")).toBe("requeued");
    await settle();
    expect((await uploader.readLog(1)).entries[0].rating).toBe("wrong");
  });

  it("takes a rating off by uploading the frame again with none", async () => {
    const { uploader, calls, entry } = await uploadRated("correct");
    expect(await uploader.rate(entry, "unrated")).toBe("requeued");
    await settle();
    expect(
      calls.map(({ url, init }) => `${init.method} ${url.pathname}`),
    ).toEqual(["DELETE /ws/proj/images", "POST /ws/proj/upload"]);
    expect(calls[1].url.searchParams.getAll("tag")).not.toContain("correct");
    expect((await uploader.readLog(1)).entries[0].rating).toBe("unrated");
  });

  it("changes nothing when Roboflow will not delete the frame", async () => {
    let deletes = true;
    const { uploader, calls, log, store } = harness((url, init) =>
      init.method === "DELETE" && !deletes ? json({}, 503) : ok(url),
    );
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.resolve("wrong");
    await settle();
    calls.length = 0;
    deletes = false;
    const [entry] = (await uploader.readLog(1)).entries;
    expect(await uploader.rate(entry, "correct")).toBe("busy");
    await settle();
    expect(calls).toHaveLength(1);
    expect(store.samples.size).toBe(0);
    expect(log.entries).toMatchObject([{ rating: "wrong" }]);
  });

  it("deletes nothing when the picture to upload again was not kept", async () => {
    const { uploader, calls, entry, log } = await uploadRated("wrong");
    log.originals.clear();
    expect(await uploader.rate(entry, "correct")).toBe("rejected");
    expect(calls).toHaveLength(0);
    expect(log.entries).toHaveLength(1);
  });

  const DRAWN = [{ xmin: 0.1, ymin: 0.2, xmax: 0.3, ymax: 0.45 }];
  const annotationOf = (call: { init: RequestInit }) =>
    (JSON.parse(String(call.init.body)) as { annotationFile: string })
      .annotationFile;

  it("labels an unrated frame in place with boxes drawn by hand", async () => {
    const { uploader, calls, entry } = await uploadUnrated();
    expect(await uploader.annotate(entry, DRAWN)).toBe("rated");
    expect(calls.map(({ url }) => url.pathname)).toEqual([
      "/ws/proj/annotate/img1",
    ]);
    // Fractions of the 100px picture, as whole pixels of it.
    const file = annotationOf(calls[0]);
    expect(file).toContain("<name>police</name>");
    expect(file).toContain(
      "<xmin>10</xmin><ymin>20</ymin><xmax>30</xmax><ymax>45</ymax>",
    );
    expect(file).toContain("<width>100</width><height>100</height>");
    const [after] = (await uploader.readLog(1)).entries;
    expect(after).toMatchObject({ rating: "drawn", drawn: DRAWN });
  });

  const holdByHand = async () => {
    const built = harness(ok);
    built.uploader.setTarget(TARGET);
    built.uploader.setAsking(false);
    built.uploader.accept(saved("hand.jpg", "manual"));
    await settle();
    const [entry] = (await built.uploader.readLog(1)).entries;
    return { ...built, entry };
  };

  it("sends a held frame for the first time once boxes are drawn on it", async () => {
    const { uploader, calls, entry } = await holdByHand();
    expect(await uploader.annotate(entry, DRAWN)).toBe("requeued");
    await settle();
    expect(calls.map(({ url }) => url.pathname)).toEqual([
      "/ws/proj/upload",
      "/ws/proj/annotate/img1",
    ]);
    expect(calls[0].url.searchParams.getAll("tag")).toEqual(
      expect.arrayContaining(["manual", "drawn"]),
    );
    expect(annotationOf(calls[1])).toContain("<name>police</name>");
    const { entries, total } = await uploader.readLog(10);
    expect(total).toBe(1);
    expect(entries[0]).toMatchObject({
      outcome: "uploaded",
      rating: "drawn",
      drawn: DRAWN,
      imageId: "img1",
    });
  });

  it("sends a close-up of a box drawn small on a large picture, beside the frame itself", async () => {
    const built = harness(ok, undefined, 2_000);
    built.uploader.setTarget(TARGET);
    built.uploader.setAsking(false);
    built.uploader.accept(saved("hand.jpg", "manual"));
    await settle();
    const [entry] = (await built.uploader.readLog(1)).entries;
    // 100px wide in the 2000px picture: a look of the model's 512px.
    const small = [{ xmin: 0.5, ymin: 0.5, xmax: 0.55, ymax: 0.54 }];
    expect(await built.uploader.annotate(entry, small)).toBe("requeued");
    await settle();
    const uploads = built.calls.filter(({ url }) =>
      url.pathname.endsWith("/upload"),
    );
    expect(
      uploads.map(({ init }) => (init.body as FormData).get("name")),
    ).toEqual(["hand.jpg", "hand-look1.jpg"]);
    expect(uploads[1].url.searchParams.getAll("tag")).toEqual(
      expect.arrayContaining(["drawn", "look"]),
    );
    const { entries } = await built.uploader.readLog(10);
    expect(entries.map(({ name, rating }) => [name, rating])).toEqual([
      ["hand-look1.jpg", "drawn"],
      ["hand.jpg", "drawn"],
    ]);
    // One for the frame: its close-up is the same vehicle again.
    expect(built.uploader.getSnapshot().collected).toBe(1);
  });

  it("replaces the close-ups of an earlier drawing when the frame is drawn on again", async () => {
    const built = harness(ok, undefined, 2_000);
    built.uploader.setTarget(TARGET);
    built.uploader.setAsking(false);
    built.uploader.accept(saved("hand.jpg", "manual"));
    await settle();
    const [held] = (await built.uploader.readLog(1)).entries;
    await built.uploader.annotate(held, [
      { xmin: 0.5, ymin: 0.5, xmax: 0.55, ymax: 0.54 },
    ]);
    await settle();
    const landed = (await built.uploader.readLog(10)).entries;
    const frame = landed.find(({ name }) => name === "hand.jpg");
    const closeUp = landed.find(({ name }) => name === "hand-look1.jpg");
    built.calls.length = 0;
    expect(
      frame &&
        (await built.uploader.annotate(frame, [
          { xmin: 0.2, ymin: 0.2, xmax: 0.25, ymax: 0.24 },
        ])),
    ).toBe("requeued");
    await settle();
    const deleted = built.calls
      .filter(({ init }) => init.method === "DELETE")
      .flatMap(
        ({ init }) =>
          (JSON.parse(String(init.body)) as { images: string[] }).images,
      );
    expect(deleted).toContain(closeUp?.imageId);
    // The old close-up is gone before the new one is sent.
    const order = built.calls.map(({ url, init }) =>
      init.method === "DELETE"
        ? "delete"
        : url.pathname.endsWith("/upload")
          ? String((init.body as FormData).get("name"))
          : "annotate",
    );
    expect(order.lastIndexOf("delete")).toBeLessThan(
      order.indexOf("hand-look1.jpg"),
    );
    const names = (await built.uploader.readLog(10)).entries.map(
      ({ name }) => name,
    );
    expect(names.toSorted()).toEqual(["hand-look1.jpg", "hand.jpg"]);
  });

  it("sends no close-up for a box the full picture already shows large", async () => {
    const { uploader, calls, entry } = await holdByHand();
    await uploader.annotate(entry, DRAWN);
    await settle();
    expect(
      calls.filter(({ url }) => url.pathname.endsWith("/upload")),
    ).toHaveLength(1);
  });

  it("keeps a held frame, unsent, when nothing is drawn on it", async () => {
    const { uploader, calls, entry, log } = await holdByHand();
    expect(await uploader.annotate(entry, [])).toBe("rejected");
    await settle();
    expect(calls).toHaveLength(0);
    expect(log.entries).toMatchObject([{ outcome: "held" }]);
  });

  it("offers a held frame no verdict, which would send it without boxes", async () => {
    const { uploader, calls, entry } = await holdByHand();
    expect(await uploader.rate(entry, "wrong")).toBe("rejected");
    expect(calls).toHaveLength(0);
  });

  it("deletes a held frame from the log without asking Roboflow", async () => {
    const { uploader, calls, entry, log } = await holdByHand();
    expect(await uploader.remove(entry)).toBeUndefined();
    expect(calls).toHaveLength(0);
    expect(log.entries).toHaveLength(0);
    expect(log.originals.size).toBe(0);
  });

  it("leaves held frames out of what a copy of the log would send", async () => {
    const { uploader } = await holdByHand();
    expect(await uploader.countMissing()).toBe(0);
  });

  it("replaces a rated frame's label with drawn boxes by uploading it again", async () => {
    const { uploader, calls, entry } = await uploadRated("correct");
    expect(await uploader.annotate(entry, DRAWN)).toBe("requeued");
    await settle();
    expect(
      calls.map(({ url, init }) => `${init.method} ${url.pathname}`),
    ).toEqual([
      "DELETE /ws/proj/images",
      "POST /ws/proj/upload",
      "POST /ws/proj/annotate/img2",
    ]);
    const tags = calls[1].url.searchParams.getAll("tag");
    expect(tags).toContain("drawn");
    expect(tags).not.toContain("correct");
    // Only what was drawn: the detector's own box is not sent with it.
    expect(annotationOf(calls[2]).match(/<object>/g)).toHaveLength(1);
    expect(annotationOf(calls[2])).not.toContain("police-suv");
    const [after] = (await uploader.readLog(1)).entries;
    expect(after).toMatchObject({ rating: "drawn", drawn: DRAWN });
    // The detector's boxes stay on record, so the frame can be rated back.
    expect(after.boxes).toHaveLength(1);
    expect(uploader.getSnapshot().landed.drawn).toBe(1);
    // Counted when it landed rated right, and not again for the drawing.
    expect(uploader.getSnapshot().collected).toBe(1);
  });

  it("redraws a drawn frame, and drops the drawing when it is rated instead", async () => {
    const { uploader, entry } = await uploadRated("correct");
    await uploader.annotate(entry, DRAWN);
    await settle();
    const [drawn] = (await uploader.readLog(1)).entries;
    const again = [{ xmin: 0.5, ymin: 0.5, xmax: 0.9, ymax: 0.9 }];
    expect(await uploader.annotate(drawn, again)).toBe("requeued");
    await settle();
    const [redrawn] = (await uploader.readLog(1)).entries;
    expect(redrawn).toMatchObject({ rating: "drawn", drawn: again });
    expect(await uploader.rate(redrawn, "correct")).toBe("requeued");
    await settle();
    const [rated] = (await uploader.readLog(1)).entries;
    expect(rated.rating).toBe("correct");
    expect(rated.drawn).toBeUndefined();
  });

  it("sends nothing for a drawing with no box of any area, or no kept picture", async () => {
    const { uploader, calls, entry, log } = await uploadRated("correct");
    expect(await uploader.annotate(entry, [])).toBe("rejected");
    expect(
      await uploader.annotate(entry, [
        { xmin: 0.4, ymin: 0.4, xmax: 0.4, ymax: 0.6 },
      ]),
    ).toBe("rejected");
    log.originals.clear();
    expect(await uploader.annotate(entry, DRAWN)).toBe("rejected");
    expect(calls).toHaveLength(0);
    expect(log.entries).toHaveLength(1);
  });

  it("refuses a rating the frame has no file for", async () => {
    const { uploader, calls } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("hand.jpg", "manual"));
    uploader.resolve("wrong");
    await settle();
    calls.length = 0;
    const [entry] = (await uploader.readLog(1)).entries;
    // Nothing was detected, so there are no boxes for a thumbs up to send.
    expect(await uploader.rate(entry, "correct")).toBe("rejected");
    expect(calls).toHaveLength(0);
  });

  it("rates an unrated detection wrong afterwards with an empty annotation", async () => {
    const { uploader, calls, entry } = await uploadUnrated();
    await uploader.rate(entry, "wrong");
    expect(String(calls[0].init.body)).toContain("<annotation>");
    expect(String(calls[0].init.body)).not.toContain("<object>");
    expect((await uploader.readLog(1)).entries[0].rating).toBe("wrong");
  });

  it("leaves a frame unrated, and ratable, when the rating does not land", async () => {
    let online = true;
    const { uploader, log } = harness((url) =>
      online ? ok(url) : json({}, 503),
    );
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.resolve("correct");
    await settle();
    const [rated] = (await uploader.readLog(1)).entries;
    await uploader.rate(rated, "unrated");
    await settle();
    online = false;
    const [entry] = (await uploader.readLog(1)).entries;
    expect(await uploader.rate(entry, "wrong")).toBe("busy");
    expect(log.entries[0].rating).toBe("unrated");
    expect(log.entries[0].ratings).toBeDefined();
  });

  it("deletes a logged frame from Roboflow, then from the log", async () => {
    const { uploader, calls, entry, log } = await uploadUnrated();
    expect(await uploader.remove(entry)).toBeUndefined();
    const [{ url, init }] = calls;
    expect(init.method).toBe("DELETE");
    expect(url.pathname).toBe("/ws/proj/images");
    expect(url.search).not.toContain("KEY");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer KEY");
    expect(JSON.parse(String(init.body))).toEqual({ images: ["img1"] });
    expect(log.entries).toHaveLength(0);
  });

  it("keeps the log entry when Roboflow does not delete the frame", async () => {
    let online = true;
    const { uploader, log } = harness((url) =>
      online ? ok(url) : json({}, 503),
    );
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.resolve("wrong");
    await settle();
    online = false;
    const [entry] = (await uploader.readLog(1)).entries;
    expect(await uploader.remove(entry)).toBe("busy");
    expect(log.entries).toHaveLength(1);
  });

  it("drops what was waiting for a verdict when uploads go off", async () => {
    const { uploader, store, calls } = harness(ok);
    uploader.setTarget(TARGET);
    uploader.accept(saved("a.jpg"));
    uploader.setTarget(undefined);
    await settle();
    expect(uploader.getSnapshot().awaitingVerdict).toBe(0);
    expect(store.samples.size).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe("drawnLooks", () => {
  const PICTURE = { width: 2_000, height: 2_000 };

  it("cuts the model's input size around a small box, with the box placed in it", () => {
    const [look, ...rest] = drawnLooks(
      [{ xmin: 0.5, ymin: 0.5, xmax: 0.55, ymax: 0.54 }],
      PICTURE,
    );
    expect(rest).toHaveLength(0);
    expect(look.side).toBe(512);
    // 100px wide and centered: from 206px to 306px of the 512px square.
    expect(look.boxes[0].xmin).toBeCloseTo(206 / 512);
    expect(look.boxes[0].xmax).toBeCloseTo(306 / 512);
  });

  it("gives a box near the edge a square that stays inside the picture", () => {
    const [look] = drawnLooks(
      [{ xmin: 0.97, ymin: 0, xmax: 1, ymax: 0.02 }],
      PICTURE,
    );
    // The square is pushed in from the corner, so the box sits at its edge.
    expect(look.boxes[0].xmax).toBeCloseTo(1);
    expect(look.boxes[0].ymin).toBeCloseTo(0);
    expect(look.boxes[0].xmin).toBeCloseTo(1 - 60 / 512);
  });

  it("takes one close-up for two boxes that fit in the same square", () => {
    const looks = drawnLooks(
      [
        { xmin: 0.5, ymin: 0.5, xmax: 0.55, ymax: 0.54 },
        { xmin: 0.56, ymin: 0.5, xmax: 0.6, ymax: 0.54 },
      ],
      PICTURE,
    );
    expect(looks).toHaveLength(1);
    expect(looks[0].boxes).toHaveLength(2);
  });

  it("takes a close-up each for boxes far apart, without the other's box", () => {
    const looks = drawnLooks(
      [
        { xmin: 0.1, ymin: 0.1, xmax: 0.15, ymax: 0.14 },
        { xmin: 0.8, ymin: 0.8, xmax: 0.85, ymax: 0.84 },
      ],
      PICTURE,
    );
    expect(looks.map(({ boxes }) => boxes.length)).toEqual([1, 1]);
  });

  it("leaves out a neighbor that is mostly cut off by the square's edge", () => {
    const [look] = drawnLooks(
      [
        { xmin: 0.5, ymin: 0.5, xmax: 0.55, ymax: 0.54 },
        // Starts 30px inside the square's right edge and runs 100px past it.
        { xmin: 0.638, ymin: 0.5, xmax: 0.703, ymax: 0.54 },
      ],
      PICTURE,
    );
    expect(look.boxes).toHaveLength(1);
  });

  it("takes none of a box too large for a look to enlarge", () => {
    expect(
      drawnLooks([{ xmin: 0.1, ymin: 0.1, xmax: 0.6, ymax: 0.5 }], PICTURE),
    ).toEqual([]);
  });
});

describe("readProject", () => {
  const listing = (results: unknown[], total?: number) =>
    harness((url) =>
      url.pathname.endsWith("/search") ? json({ results, total }) : ok(url),
    );

  it("asks Roboflow for a page of the project, with the key in a header", async () => {
    const { uploader, calls } = listing([]);
    uploader.setTarget(TARGET);
    await uploader.readProject(120, 60);
    const [{ url, init }] = calls;
    expect(url.pathname).toBe("/ws/proj/search");
    expect(url.search).not.toContain("KEY");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer KEY");
    expect(JSON.parse(String(init.body))).toMatchObject({
      offset: 120,
      limit: 60,
    });
  });

  it("reads each image's details and how this app rated it", async () => {
    const { uploader } = listing(
      [
        {
          id: "abc",
          name: "a.jpg",
          created: 1_700_000_000_000,
          owner: "own er",
          split: "train",
          tags: ["dashradar", "detection", "wrong"],
          annotations: { count: 3, classes: { police: 2, taxi: 1 } },
        },
      ],
      41,
    );
    uploader.setTarget(TARGET);
    expect(await uploader.readProject(0, 60)).toEqual({
      total: 41,
      images: [
        {
          id: "abc",
          name: "a.jpg",
          created: 1_700_000_000_000,
          split: "train",
          tags: ["dashradar", "detection", "wrong"],
          labels: [
            { name: "police", count: 2 },
            { name: "taxi", count: 1 },
          ],
          rating: "wrong",
          thumbnail: "https://source.roboflow.com/own%20er/abc/thumb.jpg",
          original: "https://source.roboflow.com/own%20er/abc/original.jpg",
        },
      ],
    });
  });

  it("keeps an image Roboflow says little about, and drops one with no id", async () => {
    const { uploader } = listing([{ id: "bare" }, { name: "no-id.jpg" }, 7]);
    uploader.setTarget(TARGET);
    const page = await uploader.readProject(0, 60);
    expect(page).toEqual({
      total: undefined,
      images: [
        {
          id: "bare",
          name: undefined,
          created: undefined,
          split: undefined,
          tags: [],
          labels: [],
          rating: "unrated",
          thumbnail: undefined,
          original: undefined,
        },
      ],
    });
  });

  it.each([
    [401, "unauthorized"],
    [404, "not-found"],
    [503, "busy"],
  ])(
    "reports a %i as %s instead of an empty project",
    async (status, failure) => {
      const { uploader } = harness(() => json({}, status));
      uploader.setTarget(TARGET);
      expect(await uploader.readProject(0, 60)).toEqual({ failure });
    },
  );

  it("reports an answer it cannot read, and one that never came", async () => {
    const odd = harness(() => json({ images: [] }));
    odd.uploader.setTarget(TARGET);
    expect(await odd.uploader.readProject(0, 60)).toEqual({
      failure: "rejected",
    });
    const dead = harness(() => {
      throw new Error("no network");
    });
    dead.uploader.setTarget(TARGET);
    expect(await dead.uploader.readProject(0, 60)).toEqual({
      failure: "offline",
    });
  });

  it("reads where Roboflow says one image's pictures are", async () => {
    const { uploader, calls } = harness(() =>
      json({
        image: {
          id: "a b",
          urls: { original: "https://pics/o.jpg", thumb: "https://pics/t.jpg" },
        },
      }),
    );
    uploader.setTarget(TARGET);
    expect(await uploader.readProjectImage("a b")).toEqual({
      original: "https://pics/o.jpg",
      thumb: "https://pics/t.jpg",
      annotation: undefined,
    });
    const [{ url, init }] = calls;
    expect(init.method).toBe("GET");
    expect(url.pathname).toBe("/ws/proj/images/a%20b");
    expect(url.search).not.toContain("KEY");
  });

  it("reads an image's boxes out of Roboflow's center-and-size strings", async () => {
    const { uploader } = harness(() =>
      json({
        image: {
          annotation: {
            width: 1000,
            height: 500,
            boxes: [
              // A polygon still carries its bounding box.
              {
                type: "polygon",
                label: "police",
                x: "500.0",
                y: "250.0",
                width: "200.0",
                height: "100.0",
                points: [[1, 2]],
              },
              { label: "police", x: "oops", y: 1, width: 1, height: 1 },
            ],
          },
        },
      }),
    );
    uploader.setTarget(TARGET);
    expect((await uploader.readProjectImage("x"))?.annotation).toEqual({
      width: 1000,
      height: 500,
      boxes: [{ label: "police", xmin: 400, ymin: 200, xmax: 600, ymax: 300 }],
    });
  });

  it("gives no picture address when Roboflow refuses or names none", async () => {
    const refused = harness(() => json({}, 404));
    refused.uploader.setTarget(TARGET);
    expect(await refused.uploader.readProjectImage("x")).toBeUndefined();
    const silent = harness(() => json({ image: { id: "x" } }));
    silent.uploader.setTarget(TARGET);
    expect(await silent.uploader.readProjectImage("x")).toBeUndefined();
  });

  it("labels a project image in place with the boxes drawn, in its pixels", async () => {
    const { uploader, calls } = harness((url) => ok(url));
    uploader.setTarget(TARGET);
    expect(
      await uploader.labelProjectImage(
        { id: "abc", name: "a.jpg" },
        { width: 200, height: 100 },
        [{ xmin: 0.25, ymin: 0.5, xmax: 0.75, ymax: 1 }],
      ),
    ).toBe("rated");
    const [{ url, init }] = calls;
    expect(url.pathname).toBe("/ws/proj/annotate/abc");
    const { annotationFile } = JSON.parse(String(init.body)) as {
      annotationFile: string;
    };
    expect(annotationFile).toContain("<xmin>50</xmin><ymin>50</ymin>");
    expect(annotationFile).toContain("<xmax>150</xmax><ymax>100</ymax>");
  });

  it("marks a project image as holding nothing when no boxes are given", async () => {
    const { uploader, calls } = harness((url) => ok(url));
    uploader.setTarget(TARGET);
    await uploader.labelProjectImage(
      { id: "abc" },
      { width: 10, height: 10 },
      [],
    );
    expect(String(calls[0].init.body)).not.toContain("<object>");
  });

  it("says so when Roboflow keeps the label a project image already had", async () => {
    const { uploader } = harness(() => json({}, 409));
    uploader.setTarget(TARGET);
    expect(
      await uploader.labelProjectImage(
        { id: "abc" },
        { width: 10, height: 10 },
        [],
      ),
    ).toBe("conflict");
  });

  it("deletes a project image, and reports a refusal", async () => {
    const fine = harness((url) => ok(url));
    fine.uploader.setTarget(TARGET);
    expect(await fine.uploader.removeProjectImage("abc")).toBeUndefined();
    const [{ url, init }] = fine.calls;
    expect(init.method).toBe("DELETE");
    expect(url.pathname).toBe("/ws/proj/images");
    expect(JSON.parse(String(init.body))).toEqual({ images: ["abc"] });
    const refused = harness(() => json({}, 401));
    refused.uploader.setTarget(TARGET);
    expect(await refused.uploader.removeProjectImage("abc")).toBe(
      "unauthorized",
    );
  });

  it("deletes many images in batches, and stops at the first that fails", async () => {
    const ids = Array.from({ length: 120 }, (_, index) => `img${index}`);
    let requests = 0;
    const { uploader, calls } = harness((url) => {
      requests += 1;
      return requests === 3 ? json({}, 503) : ok(url);
    });
    uploader.setTarget(TARGET);
    const { removed, failure } = await uploader.removeProjectImages(ids);
    expect(failure).toBe("busy");
    // Everything Roboflow let go before the failure, and nothing after it.
    const sent = calls
      .slice(0, 2)
      .flatMap(
        ({ init }) =>
          (JSON.parse(String(init.body)) as { images: string[] }).images,
      );
    expect(removed).toEqual(sent);
    expect(removed).toEqual(ids.slice(0, removed.length));
    expect(removed.length).toBeLessThan(ids.length);
  });

  it("drops this device's log entry for an image deleted with the batch", async () => {
    const { uploader, log } = harness((url) => ok(url));
    uploader.setTarget(TARGET);
    await log.add({
      at: 1,
      name: "a.jpg",
      project: "ws/proj",
      outcome: "uploaded",
      rating: "wrong",
      imageId: "abc",
    });
    await uploader.removeProjectImages(["abc", "other"]);
    expect(log.entries).toHaveLength(0);
  });

  it("asks nothing while uploads are off", async () => {
    const { uploader, calls } = listing([]);
    expect(await uploader.readProject(0, 60)).toEqual({ failure: "rejected" });
    expect(calls).toHaveLength(0);
  });
});

describe("copyLog", () => {
  const picture = { image: new Blob(["jpeg"]), tags: ["dashradar"] };
  const logged = (name: string, more: Partial<UploadLogEntry> = {}) => ({
    name,
    at: 1,
    outcome: "uploaded" as const,
    rating: "unrated" as const,
    // The same name as the target: a project made again under its old name.
    project: "ws/proj",
    imageId: `old-${name}`,
    ...more,
  });
  /** A project holding the given image ids, which takes uploads as `new-N`. */
  const project = (
    held: string[],
    refuse: (upload: number) => Response | undefined = () => undefined,
  ) => {
    let uploads = 0;
    return harness((url) => {
      if (url.pathname.endsWith("/search")) {
        return json({
          results: held.map((id) => ({ id })),
          total: held.length,
        });
      }
      if (url.pathname.endsWith("/upload")) {
        uploads += 1;
        const refused = refuse(uploads);
        if (refused) {
          return refused;
        }
        held.push(`new-${uploads}`);
        return json({ success: true, id: `new-${uploads}` });
      }
      return json({ success: true });
    });
  };
  const sent = (calls: { url: URL }[], end: string) =>
    calls.filter(({ url }) => url.pathname.includes(end));

  it("sends the frames the project does not hold, each under its rating, whatever the project is called", async () => {
    const { uploader, log, calls } = project(["old-here.jpg"]);
    uploader.setTarget(TARGET);
    await log.add(logged("here.jpg"), picture);
    await log.add(logged("a.jpg"), picture);
    await log.add(
      logged("b.jpg", { rating: "wrong", ratings: { wrong: "<w/>" } }),
      picture,
    );
    expect(await uploader.countMissing()).toBe(2);
    expect(await uploader.copyLog()).toEqual({ copied: 2, skipped: 0, of: 2 });
    // One upload each, and an annotation only for the rated one.
    expect(sent(calls, "/upload")).toHaveLength(2);
    expect(sent(calls, "/annotate/")).toHaveLength(1);
    expect(
      sent(calls, "/upload").filter(({ url }) =>
        url.searchParams.getAll("tag").includes("wrong"),
      ),
    ).toHaveLength(1);
    // The log now carries the new ids, so a second run finds nothing to send.
    expect(await uploader.countMissing()).toBe(0);
  });

  it("leaves alone what was refused or has no picture kept", async () => {
    const { uploader, log, calls } = project([]);
    uploader.setTarget(TARGET);
    await log.add(logged("refused.jpg", { outcome: "refused" }), picture);
    await log.add(logged("bare.jpg"));
    expect(await uploader.countMissing()).toBe(0);
    await uploader.copyLog();
    expect(sent(calls, "/upload")).toHaveLength(0);
  });

  it("skips a frame Roboflow refuses and carries on, but stops when the key is refused", async () => {
    const refusing = project([], (upload) =>
      upload === 1 ? json({}, 400) : undefined,
    );
    refusing.uploader.setTarget(TARGET);
    await refusing.log.add(logged("a.jpg"), picture);
    await refusing.log.add(logged("b.jpg"), picture);
    expect(await refusing.uploader.copyLog()).toEqual({
      copied: 1,
      skipped: 1,
      of: 2,
    });
    const locked = project([], () => json({}, 401));
    locked.uploader.setTarget(TARGET);
    await locked.log.add(logged("a.jpg"), picture);
    await locked.log.add(logged("b.jpg"), picture);
    expect(await locked.uploader.copyLog()).toEqual({
      copied: 0,
      skipped: 0,
      of: 2,
      failure: "unauthorized",
    });
    // Stopped at the first, so the second was never tried.
    expect(sent(locked.calls, "/upload")).toHaveLength(1);
  });

  it("sends nothing when the project cannot be listed", async () => {
    const { uploader, log, calls } = harness((url) =>
      url.pathname.endsWith("/search") ? json({}, 503) : ok(url),
    );
    uploader.setTarget(TARGET);
    await log.add(logged("a.jpg"), picture);
    // Not knowing what the project holds is no reason to send everything.
    expect(await uploader.countMissing()).toBe(0);
    expect((await uploader.copyLog()).failure).toBe("busy");
    expect(sent(calls, "/upload")).toHaveLength(0);
  });
});

describe("offerCutoutRegion", () => {
  const FRAME = { width: 2000, height: 1000 };
  const detection = (
    score: number,
    box: { xmin: number; ymin: number; xmax: number; ymax: number },
  ) => ({ label: "vehicle", score, box });

  const inside = ({ sx, sy, side }: ReturnType<typeof offerCutoutRegion>) =>
    sx >= 0 && sy >= 0 && sx + side <= FRAME.width && sy + side <= FRAME.height;

  it("centers on the highest-scoring detection with room around it", () => {
    const region = offerCutoutRegion(FRAME, [
      detection(0.6, { xmin: 0.1, ymin: 0.1, xmax: 0.2, ymax: 0.3 }),
      detection(0.9, { xmin: 0.4, ymin: 0.4, xmax: 0.6, ymax: 0.6 }),
    ]);
    expect(region.sx + region.side / 2).toBeCloseTo(1000);
    expect(region.sy + region.side / 2).toBeCloseTo(500);
    // The box is 400px wide, and the cutout shows more than the box.
    expect(region.side).toBeGreaterThan(400);
    expect(inside(region)).toBe(true);
  });

  it("slides back inside the frame for a vehicle at the edge", () => {
    const region = offerCutoutRegion(FRAME, [
      detection(0.9, { xmin: 0.9, ymin: 0.7, xmax: 1.05, ymax: 1.1 }),
    ]);
    expect(inside(region)).toBe(true);
    expect(region.sx + region.side).toBeCloseTo(FRAME.width);
  });

  it("never asks for more than the frame holds", () => {
    const region = offerCutoutRegion(FRAME, [
      detection(0.9, { xmin: 0, ymin: 0, xmax: 1, ymax: 1 }),
    ]);
    expect(region.side).toBe(FRAME.height);
    expect(inside(region)).toBe(true);
  });

  it("does not blow a distant vehicle up to fill the picture", () => {
    const region = offerCutoutRegion(FRAME, [
      detection(0.9, { xmin: 0.5, ymin: 0.5, xmax: 0.505, ymax: 0.51 }),
    ]);
    // A 10px box: the cutout stays many times wider than it.
    expect(region.side).toBeGreaterThan(100);
    expect(inside(region)).toBe(true);
  });

  it("falls back to the middle of the frame with nothing detected", () => {
    expect(offerCutoutRegion(FRAME, [])).toEqual({
      sx: 500,
      sy: 0,
      side: 1000,
    });
  });
});

describe("importSquares", () => {
  const WIDE = { width: 2_000, height: 1_000 };

  it("slides the square along the long edge to hold a box off center", () => {
    const [square, ...rest] = importSquares(
      [{ xmin: 0.8, ymin: 0.4, xmax: 0.9, ymax: 0.6 }],
      WIDE,
    );
    expect(rest).toHaveLength(0);
    expect(square.side).toBe(1_000);
    // Centered on the box at 1700px, then pushed back inside the picture.
    expect(square.center.x).toBeCloseTo(0.85);
    // 1600px to 1800px of a square that starts at 1000px.
    expect(square.boxes[0].xmin).toBeCloseTo(0.6);
    expect(square.boxes[0].xmax).toBeCloseTo(0.8);
    expect(square.boxes[0].ymin).toBeCloseTo(0.4);
  });

  it("takes the whole of a square picture", () => {
    const [square] = importSquares(
      [{ xmin: 0.1, ymin: 0.1, xmax: 0.2, ymax: 0.2 }],
      { width: 800, height: 800 },
    );
    expect(square.boxes[0]).toEqual({
      xmin: 0.1,
      ymin: 0.1,
      xmax: 0.2,
      ymax: 0.2,
    });
  });

  it("holds boxes that fit together in one square", () => {
    const squares = importSquares(
      [
        { xmin: 0.3, ymin: 0.4, xmax: 0.4, ymax: 0.6 },
        { xmin: 0.6, ymin: 0.4, xmax: 0.7, ymax: 0.6 },
      ],
      WIDE,
    );
    expect(squares).toHaveLength(1);
    expect(squares[0].boxes).toHaveLength(2);
  });

  it("cuts a square each for boxes too far apart to share one", () => {
    const squares = importSquares(
      [
        { xmin: 0.9, ymin: 0.4, xmax: 1, ymax: 0.6 },
        { xmin: 0, ymin: 0.4, xmax: 0.1, ymax: 0.6 },
      ],
      WIDE,
    );
    expect(squares.map(({ boxes }) => boxes.length)).toEqual([1, 1]);
    expect(squares[0].center.x).toBeCloseTo(0.05);
    expect(squares[1].center.x).toBeCloseTo(0.95);
  });

  it("slides down a tall picture instead of across it", () => {
    const [square] = importSquares(
      [{ xmin: 0.4, ymin: 0.8, xmax: 0.6, ymax: 0.9 }],
      { width: 1_000, height: 2_000 },
    );
    expect(square.center).toEqual({ x: 0.5, y: 0.85 });
  });

  it("leaves out a square that would show too little of its box", () => {
    // A box across the whole of a picture three times as wide as it is tall.
    expect(
      importSquares([{ xmin: 0, ymin: 0.4, xmax: 1, ymax: 0.6 }], {
        width: 3_000,
        height: 1_000,
      }),
    ).toHaveLength(0);
  });
});

describe("addPicture", () => {
  const PICTURE = new Blob(["png"], { type: "image/png" });
  const BOXES = [{ xmin: 0.2, ymin: 0.2, xmax: 0.6, ymax: 0.6 }];

  it("sends a labeled picture while camera uploads are switched off", async () => {
    const { uploader, calls } = harness(ok);
    expect(await uploader.addPicture(TARGET, PICTURE, BOXES)).toBe("rated");
    expect(calls.map(({ url }) => url.pathname)).toEqual([
      "/ws/proj/upload",
      "/ws/proj/annotate/img1",
    ]);
    expect(calls[0].url.searchParams.getAll("tag")).toEqual(
      expect.arrayContaining(["import", "drawn"]),
    );
    expect(String(calls[1].init.body)).toContain("police");
    const { entries } = await uploader.readLog(10);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      outcome: "uploaded",
      rating: "drawn",
      imageId: "img1",
    });
    expect(uploader.getSnapshot().landed.drawn).toBe(1);
  });

  it("reports why Roboflow turned it away and logs nothing", async () => {
    const { uploader } = harness(() => json({}, 401));
    expect(await uploader.addPicture(TARGET, PICTURE, BOXES)).toBe(
      "unauthorized",
    );
    expect((await uploader.readLog(10)).entries).toHaveLength(0);
  });

  it("sends a picture with no boxes as one that holds nothing", async () => {
    const { uploader, calls } = harness(ok);
    expect(await uploader.addPicture(TARGET, PICTURE, [])).toBe("rated");
    expect(calls.map(({ url }) => url.pathname)).toEqual([
      "/ws/proj/upload",
      "/ws/proj/annotate/img1",
    ]);
    expect(calls[0].url.searchParams.getAll("tag")).toEqual(
      expect.arrayContaining(["import", "wrong"]),
    );
    // An annotation file with no objects is what marks the image null.
    const { annotationFile } = JSON.parse(String(calls[1].init.body)) as {
      annotationFile: string;
    };
    expect(annotationFile).toContain("<annotation>");
    expect(annotationFile).not.toContain("<object>");
    expect((await uploader.readLog(10)).entries[0]).toMatchObject({
      outcome: "uploaded",
      rating: "wrong",
    });
  });

  it("sends nothing when no box is large enough to be one", async () => {
    const { uploader, calls } = harness(ok);
    const flat = [{ xmin: 0.2, ymin: 0.2, xmax: 0.6, ymax: 0.2 }];
    expect(await uploader.addPicture(TARGET, PICTURE, flat)).toBe("rejected");
    expect(calls).toHaveLength(0);
  });
});
