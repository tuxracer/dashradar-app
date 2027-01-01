import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  frameOffsetPercent,
  LOG_PAGE_SIZE,
  ratingsOfferedFor,
  UploadLogScreen,
} from "@/components/UploadLogScreen";
import { SampleUploadProvider } from "@/context/SampleUploadContext";
import { SettingsProvider, STORAGE_KEY } from "@/context/SettingsContext";
import type { LoggedUpload, RoboflowUploader } from "@/lib/roboflowUpload";

const entry = (
  seq: number,
  patch: Partial<LoggedUpload> = {},
): LoggedUpload => ({
  seq,
  name: `frame-${seq}.jpg`,
  at: Date.UTC(2026, 11, 25, 12, seq),
  outcome: "uploaded",
  rating: "correct",
  project: "ws/proj",
  imageId: `img${seq}`,
  thumbnail: new Blob(["jpeg"], { type: "image/jpeg" }),
  ...patch,
});

/** Renders the screen over an uploader whose log holds the given entries. */
const renderLog = (
  log: LoggedUpload[],
  readOriginal: RoboflowUploader["readOriginal"] = async () => undefined,
  annotate: RoboflowUploader["annotate"] = async () => "rated" as const,
  elsewhere = 0,
  copyLog: RoboflowUploader["copyLog"] = async () => ({
    copied: 0,
    skipped: 0,
    of: 0,
  }),
  remove: RoboflowUploader["remove"] = async () => undefined,
) => {
  const readLog = vi.fn(async (limit: number) => ({
    entries: log.slice(0, limit),
    total: log.length,
  }));
  const uploader: RoboflowUploader = {
    getSnapshot: () => SNAPSHOT,
    subscribe: () => () => {},
    setTarget: () => {},
    setAsking: () => {},
    accept: () => false,
    resolve: () => {},
    discard: () => {},
    flush: () => {},
    rate: async () => "rated" as const,
    annotate,
    remove,
    readOriginal,
    readProject: async () => ({ images: [] }),
    readProjectImage: async () => undefined,
    findLogged: async () => undefined,
    labelProjectImage: async () => "rated" as const,
    removeProjectImage: async () => undefined,
    removeProjectImages: async () => ({ removed: [] }),
    countMissing: async () => elsewhere,
    copyLog,
    readLog,
    addPicture: async () => "rated",
  };
  const view = render(
    <SettingsProvider>
      <SampleUploadProvider createUploader={() => uploader}>
        <UploadLogScreen onClose={() => {}} />
      </SampleUploadProvider>
    </SettingsProvider>,
  );
  return { user: userEvent.setup(), readLog, ...view };
};

const SNAPSHOT = {
  awaitingVerdict: 0,
  queued: 0,
  uploaded: 0,
  landed: { correct: 0, wrong: 0, unrated: 0, drawn: 0 },
  collected: 0,
};

let minted = 0;
beforeEach(() => {
  minted = 0;
  // jsdom implements neither.
  URL.createObjectURL = vi.fn(() => `blob:mock/${(minted += 1)}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  window.localStorage.clear();
});

describe("ratingsOfferedFor", () => {
  const files = { correct: "<a/>", wrong: "<a/>" };

  it("offers an unrated detection both verdicts, with or without its picture", () => {
    expect(
      ratingsOfferedFor(entry(1, { rating: "unrated", ratings: files })),
    ).toEqual(["wrong", "correct"]);
  });

  it("offers a rated frame the other verdict and no rating, when its picture was kept", () => {
    const rated = { rating: "wrong", ratings: files } as const;
    expect(ratingsOfferedFor(entry(1, { ...rated, original: true }))).toEqual([
      "correct",
      "unrated",
    ]);
    // Changing it means uploading it again, which needs the picture.
    expect(ratingsOfferedFor(entry(1, rated))).toEqual([]);
  });

  it("never offers a thumbs up for a frame with nothing detected", () => {
    const bare = { ratings: { wrong: "<a/>" }, original: true };
    expect(ratingsOfferedFor(entry(1, { ...bare, rating: "unrated" }))).toEqual(
      ["wrong"],
    );
    expect(ratingsOfferedFor(entry(1, { ...bare, rating: "wrong" }))).toEqual([
      "unrated",
    ]);
  });

  it("offers nothing for a frame Roboflow refused", () => {
    expect(
      ratingsOfferedFor(
        entry(1, {
          outcome: "refused",
          imageId: undefined,
          rating: "unrated",
          ratings: files,
          original: true,
        }),
      ),
    ).toEqual([]);
  });

  it("offers no verdict for a frame held on the phone, which only boxes can send", () => {
    expect(
      ratingsOfferedFor(
        entry(1, {
          outcome: "held",
          imageId: undefined,
          rating: "unrated",
          original: true,
        }),
      ),
    ).toEqual([]);
  });
});

describe("frameOffsetPercent", () => {
  // The offset is a share of the window's height; the frame is 1/0.6 of it.
  const windowTop = (focusY: number) =>
    (-frameOffsetPercent(focusY) / 100) * 0.6;

  it("puts a focus in the middle of the frame in the middle of the window", () => {
    expect(windowTop(0.5)).toBeCloseTo(0.2);
  });

  it("stops at the frame's edges for a focus near either one", () => {
    expect(windowTop(0.05)).toBeCloseTo(0);
    expect(windowTop(0.95)).toBeCloseTo(0.4);
  });
});

describe("UploadLogScreen", () => {
  it("opens the newest frame, then whichever tile is tapped", async () => {
    const { user } = renderLog([entry(3), entry(2), entry(1)]);
    const detail = await screen.findByTestId("upload-log-detail");
    expect(within(detail).getByText(/frame-3\.jpg/)).toBeInTheDocument();
    await user.click(screen.getAllByTestId("upload-log-tile")[2]);
    expect(
      within(screen.getByTestId("upload-log-detail")).getByText(/frame-1\.jpg/),
    ).toBeInTheDocument();
  });

  it("swaps the opened frame to its full picture, and gives it back on moving on", async () => {
    const full = new Blob(["full"], { type: "image/jpeg" });
    const { user } = renderLog(
      [entry(2, { original: true }), entry(1)],
      async () => full,
    );
    const detail = await screen.findByTestId("upload-log-detail");
    const fullUrl = await vi.waitFor(() => {
      const made = vi
        .mocked(URL.createObjectURL)
        .mock.calls.findIndex(([blob]) => blob === full);
      expect(made).toBeGreaterThanOrEqual(0);
      return `blob:mock/${made + 1}`;
    });
    await vi.waitFor(() =>
      expect(detail.querySelector("img")?.getAttribute("src")).toBe(fullUrl),
    );
    await user.click(screen.getAllByTestId("upload-log-tile")[1]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(fullUrl);
  });

  it("opens each box of a frame on its own, at the size the model got it", async () => {
    const boxes = [
      { xmin: 0.25, ymin: 0.5, xmax: 0.5, ymax: 0.625 },
      { xmin: 0, ymin: 0, xmax: 0.125, ymax: 0.125 },
    ];
    const { user } = renderLog(
      [entry(1, { original: true, boxes })],
      async () => new Blob(["full"], { type: "image/jpeg" }),
    );
    await user.click(await screen.findByTestId("close-up-open"));
    const size = async () => {
      const canvas = await screen.findByTestId("review-crop");
      return [canvas.getAttribute("width"), canvas.getAttribute("height")];
    };
    expect(await size()).toEqual(["128", "64"]);
    await user.click(screen.getByTestId("close-up-next"));
    expect(await size()).toEqual(["64", "64"]);
    await user.click(screen.getByTestId("close-up-next"));
    expect(await size()).toEqual(["128", "64"]);
    await user.click(screen.getByTestId("close-up-done"));
    expect(screen.queryByTestId("close-up")).toBeNull();
  });

  it("swipes through a frame's boxes, then on to the next frame with a close-up", async () => {
    const wide = { xmin: 0.25, ymin: 0.5, xmax: 0.5, ymax: 0.625 };
    const small = { xmin: 0, ymin: 0, xmax: 0.125, ymax: 0.125 };
    const tall = { xmin: 0, ymin: 0, xmax: 0.125, ymax: 0.5 };
    const { user } = renderLog(
      [
        entry(3, { original: true, boxes: [wide, small] }),
        // Nothing to show of this one, so a swipe passes over it.
        entry(2, { original: true }),
        entry(1, { original: true, boxes: [tall] }),
      ],
      async () => new Blob(["full"], { type: "image/jpeg" }),
    );
    await user.click(await screen.findByTestId("close-up-open"));
    const swipe = (by: 1 | -1) => {
      const stage = screen.getByTestId("close-up-stage");
      fireEvent.pointerDown(stage, { pointerId: 1, clientX: 200 });
      fireEvent.pointerUp(stage, { pointerId: 1, clientX: 200 - by * 150 });
    };
    const size = async () => {
      const canvas = await screen.findByTestId("review-crop");
      return [canvas.getAttribute("width"), canvas.getAttribute("height")];
    };
    swipe(1);
    expect(await size()).toEqual(["64", "64"]);
    swipe(1);
    await vi.waitFor(async () => expect(await size()).toEqual(["64", "256"]));
    // The last one: nothing further to turn to.
    swipe(1);
    expect(await size()).toEqual(["64", "256"]);
    // Back into the first frame at its last box, the one next to this.
    swipe(-1);
    await vi.waitFor(async () => expect(await size()).toEqual(["64", "64"]));
    swipe(-1);
    expect(await size()).toEqual(["128", "64"]);
  });

  it("deletes the frame from its close-up and moves on to the next one", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const remove = vi.fn(async () => undefined);
    // Deleting is offered only while the upload is set up.
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        developerOptions: true,
        roboflowUpload: true,
        roboflowProject: "ws/proj",
        roboflowApiKey: "KEY",
      }),
    );
    const { user } = renderLog(
      [
        entry(2, {
          original: true,
          boxes: [{ xmin: 0, ymin: 0, xmax: 0.125, ymax: 0.125 }],
        }),
        entry(1, {
          original: true,
          boxes: [{ xmin: 0, ymin: 0, xmax: 0.125, ymax: 0.5 }],
        }),
      ],
      async () => new Blob(["full"], { type: "image/jpeg" }),
      undefined,
      undefined,
      undefined,
      remove,
    );
    await user.click(await screen.findByTestId("close-up-open"));
    await user.click(screen.getByTestId("close-up-remove"));
    expect(remove).toHaveBeenCalledWith(expect.objectContaining({ seq: 2 }));
    await vi.waitFor(() =>
      expect(screen.getByTestId("review-crop").getAttribute("height")).toBe(
        "256",
      ),
    );
    confirm.mockRestore();
  });

  it("offers no close-up without a kept picture or without anything boxed", async () => {
    const box = { xmin: 0.25, ymin: 0.5, xmax: 0.5, ymax: 0.625 };
    const { user } = renderLog([
      entry(2, { boxes: [box] }),
      entry(1, { original: true }),
    ]);
    await screen.findByTestId("upload-log-detail");
    expect(screen.queryByTestId("close-up-open")).toBeNull();
    await user.click(screen.getAllByTestId("upload-log-tile")[1]);
    expect(screen.queryByTestId("close-up-open")).toBeNull();
  });

  it("offers to send frames from another project here, and sends them once confirmed", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const copyLog = vi.fn(async () => ({ copied: 3, skipped: 0, of: 3 }));
    const { user } = renderLog([entry(1)], undefined, undefined, 3, copyLog);
    await user.click(await screen.findByTestId("upload-log-copy"));
    expect(copyLog).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await user.click(screen.getByTestId("upload-log-copy"));
    expect(copyLog).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("upload-log-toast")).toHaveAttribute(
      "data-failed",
      "false",
    );
    confirm.mockRestore();
  });

  it("offers nothing to send when every frame is already in this project", async () => {
    renderLog([entry(1)]);
    await screen.findAllByTestId("upload-log-tile");
    expect(screen.queryByTestId("upload-log-copy")).toBeNull();
  });

  it("reads one page, and a longer one only when older frames are asked for", async () => {
    const log = Array.from({ length: LOG_PAGE_SIZE + 5 }, (_, index) =>
      entry(LOG_PAGE_SIZE + 5 - index),
    );
    const { user, readLog } = renderLog(log);
    await user.click(await screen.findByTestId("upload-log-older"));
    expect(await screen.findAllByTestId("upload-log-tile")).toHaveLength(
      log.length,
    );
    expect(screen.queryByTestId("upload-log-older")).toBeNull();
    expect(readLog.mock.calls.map(([limit]) => limit)).toEqual([
      LOG_PAGE_SIZE,
      LOG_PAGE_SIZE * 2,
    ]);
  });

  it("mints one picture address per frame and gives every one back on leaving", async () => {
    const { user, unmount } = renderLog(
      Array.from({ length: LOG_PAGE_SIZE + 2 }, (_, index) =>
        entry(LOG_PAGE_SIZE + 2 - index),
      ),
    );
    // The second read lists the first page's frames again.
    await user.click(await screen.findByTestId("upload-log-older"));
    await screen.findAllByTestId("upload-log-tile");
    expect(URL.createObjectURL).toHaveBeenCalledTimes(LOG_PAGE_SIZE + 2);
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(LOG_PAGE_SIZE + 2);
  });
});
