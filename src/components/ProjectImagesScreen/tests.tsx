import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectImagesScreen } from "@/components/ProjectImagesScreen";
import { detectionCrop } from "@/components/ProjectReview";
import { SampleUploadProvider } from "@/context/SampleUploadContext";
import { SettingsProvider, STORAGE_KEY } from "@/context/SettingsContext";
import { PROJECT_PAGE_SIZE } from "@/lib/roboflowUpload";
import type {
  LoggedUpload,
  ProjectImage,
  ProjectPage,
  RoboflowUploader,
} from "@/lib/roboflowUpload";

const image = (index: number): ProjectImage => ({
  id: `img${index}`,
  name: `frame-${index}.jpg`,
  // Newest first is the sheet's order, so a lower index is a later image.
  created: Date.UTC(2026, 11, 26, 12) - index * 60_000,
  split: "train",
  tags: ["dashradar"],
  labels: [],
  rating: "unrated",
});

/** Turns the reviewer by one image, the way a finger does. */
const swipe = (by: 1 | -1) => {
  const stage = screen.getByTestId("review-stage");
  fireEvent.pointerDown(stage, { pointerId: 1, clientX: 200 });
  fireEvent.pointerUp(stage, { pointerId: 1, clientX: 200 - by * 150 });
};

/** A project image with a vehicle boxed on it, which the reviewer shows. */
const boxed = (index: number): ProjectImage => ({
  ...image(index),
  thumbnail: `https://thumb/${index}.jpg`,
  labels: [{ name: "police", count: 1 }],
});

const SNAPSHOT = {
  awaitingVerdict: 0,
  queued: 0,
  uploaded: 0,
  landed: { correct: 0, wrong: 0, unrated: 0, drawn: 0 },
  collected: 0,
};

/** Renders the screen over a project answered by `readProject`. */
const renderProject = (
  readProject: RoboflowUploader["readProject"],
  {
    configured = true,
    readProjectImage = async () => undefined,
    logged,
    rate = async () => "rejected",
    labelProjectImage = async () => "rejected",
    removeProjectImage = async () => undefined,
    removeLogged = async () => undefined,
    removeProjectImages = async (ids) => ({ removed: [...ids] }),
  }: {
    removeProjectImages?: RoboflowUploader["removeProjectImages"];
    configured?: boolean;
    readProjectImage?: RoboflowUploader["readProjectImage"];
    /** This device's log entry for whichever image is opened. */
    logged?: LoggedUpload;
    rate?: RoboflowUploader["rate"];
    labelProjectImage?: RoboflowUploader["labelProjectImage"];
    removeProjectImage?: RoboflowUploader["removeProjectImage"];
    removeLogged?: RoboflowUploader["remove"];
  } = {},
) => {
  if (configured) {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        developerOptions: true,
        roboflowUpload: true,
        roboflowProject: "ws/proj",
        roboflowApiKey: "KEY",
      }),
    );
  }
  const uploader = {
    getSnapshot: () => SNAPSHOT,
    subscribe: () => () => {},
    setTarget: () => {},
    setAsking: () => {},
    flush: () => {},
    readProject,
    readProjectImage,
    findLogged: async () => logged,
    rate,
    labelProjectImage,
    removeProjectImage,
    removeProjectImages,
    remove: removeLogged,
  } as unknown as RoboflowUploader;
  render(
    <SettingsProvider>
      <SampleUploadProvider createUploader={() => uploader}>
        <ProjectImagesScreen onClose={() => {}} onShowLog={() => {}} />
      </SampleUploadProvider>
    </SettingsProvider>,
  );
  return userEvent.setup();
};

/** A project of `count` images, served a page at a time like Roboflow does. */
const projectOf = (count: number, make = image) =>
  vi.fn(
    async (offset: number, limit: number): Promise<ProjectPage> => ({
      total: count,
      images: Array.from(
        { length: Math.max(0, Math.min(limit, count - offset)) },
        (_, index) => make(offset + index),
      ),
    }),
  );

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("ProjectImagesScreen", () => {
  it("opens what is boxed on an image on its own, at the size the model gets it", async () => {
    const user = renderProject(projectOf(1, boxed), {
      readProjectImage: async () => ({
        original: "https://given/o.jpg",
        annotation: {
          width: 1024,
          height: 1024,
          boxes: [{ label: "police", xmin: 0, ymin: 0, xmax: 256, ymax: 128 }],
        },
      }),
    });
    await user.click(await screen.findByTestId("close-up-open"));
    const canvas = await screen.findByTestId("review-crop");
    expect([
      canvas.getAttribute("width"),
      canvas.getAttribute("height"),
    ]).toEqual(["128", "64"]);
    await user.click(screen.getByTestId("close-up-done"));
    expect(screen.queryByTestId("close-up")).toBeNull();
  });

  it("deletes an image from its close-up and moves on to the next one", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const removeProjectImage = vi.fn(async () => undefined);
    const user = renderProject(projectOf(2, boxed), {
      removeProjectImage,
      readProjectImage: async (id) => ({
        original: `https://given/${id}.jpg`,
        annotation: {
          width: 1024,
          height: 1024,
          // The second image's box is the taller one.
          boxes: [
            {
              label: "police",
              xmin: 0,
              ymin: 0,
              xmax: 128,
              ymax: id === "img0" ? 128 : 512,
            },
          ],
        },
      }),
    });
    await user.click(await screen.findByTestId("close-up-open"));
    const remove = await screen.findByTestId("close-up-remove");
    await vi.waitFor(() => expect(remove).toBeEnabled());
    await user.click(remove);
    expect(removeProjectImage).toHaveBeenCalledWith("img0");
    await vi.waitFor(() =>
      expect(screen.getByTestId("review-crop").getAttribute("height")).toBe(
        "256",
      ),
    );
    confirm.mockRestore();
  });

  it("offers no close-up of an image with nothing boxed", async () => {
    renderProject(projectOf(1));
    await screen.findByTestId("project-detail");
    expect(screen.queryByTestId("close-up-open")).toBeNull();
  });

  it("lists the project's images and opens the first", async () => {
    renderProject(projectOf(3));
    expect(await screen.findAllByTestId("project-tile")).toHaveLength(3);
    expect(screen.getByTestId("project-count")).toHaveTextContent("3");
    expect(
      within(screen.getByTestId("project-detail")).getByText(/frame-0\.jpg/),
    ).toBeInTheDocument();
    // Everything Roboflow had came in one page, so there is no more to ask for.
    expect(screen.queryByTestId("project-more")).toBeNull();
  });

  it("opens whichever tile is tapped", async () => {
    const user = renderProject(projectOf(3));
    await user.click((await screen.findAllByTestId("project-tile"))[2]);
    expect(
      within(screen.getByTestId("project-detail")).getByText(/frame-2\.jpg/),
    ).toBeInTheDocument();
  });

  it("says why the project could not be read, and reads it when asked again", async () => {
    let failing = true;
    const readProject = vi.fn(
      async (): Promise<ProjectPage> =>
        failing ? { failure: "offline" } : { images: [image(0)] },
    );
    const user = renderProject(readProject);
    expect(await screen.findByTestId("project-failure")).toBeInTheDocument();
    expect(screen.queryByTestId("project-tile")).toBeNull();
    failing = false;
    await user.click(screen.getByTestId("project-retry"));
    expect(await screen.findAllByTestId("project-tile")).toHaveLength(1);
    expect(screen.queryByTestId("project-failure")).toBeNull();
  });

  it("shows the opened image from the address Roboflow gives, then the next when one fails", async () => {
    renderProject(
      vi.fn(
        async (): Promise<ProjectPage> => ({
          images: [{ ...image(0), thumbnail: "https://built/thumb.jpg" }],
        }),
      ),
      {
        readProjectImage: async () => ({
          original: "https://given/original.jpg",
        }),
      },
    );
    const first = await screen.findByTestId("project-picture");
    expect(first).toHaveAttribute("src", "https://given/original.jpg");
    fireEvent.error(first);
    expect(screen.getByTestId("project-picture")).toHaveAttribute(
      "src",
      "https://built/thumb.jpg",
    );
  });

  it("shows the thumbnail while the full picture is on its way, and drops it once that has loaded", async () => {
    let answer: (details: { original: string }) => void = () => undefined;
    renderProject(
      vi.fn(
        async (): Promise<ProjectPage> => ({
          images: [{ ...image(0), thumbnail: "https://built/thumb.jpg" }],
        }),
      ),
      {
        readProjectImage: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      },
    );
    // Before Roboflow has said where the full picture is.
    expect(
      await screen.findByTestId("project-picture-stand-in"),
    ).toHaveAttribute("src", "https://built/thumb.jpg");
    expect(screen.queryByTestId("project-picture")).toBeNull();
    answer({ original: "https://given/original.jpg" });
    const full = await screen.findByTestId("project-picture");
    // Still under it while the full picture downloads.
    expect(screen.getByTestId("project-picture-stand-in")).toBeInTheDocument();
    fireEvent.load(full);
    expect(screen.queryByTestId("project-picture-stand-in")).toBeNull();
    expect(screen.getByTestId("project-picture")).toBeInTheDocument();
  });

  it("says what each address came to once none of them shows a picture", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 403 })),
    );
    renderProject(
      vi.fn(
        async (): Promise<ProjectPage> => ({
          images: [{ ...image(0), thumbnail: "https://built/thumb.jpg" }],
        }),
      ),
    );
    fireEvent.error(await screen.findByTestId("project-picture"));
    expect(
      await screen.findByTestId("project-picture-report"),
    ).toHaveTextContent("built/thumb.jpg: HTTP 403");
    vi.unstubAllGlobals();
  });

  it("keeps the buttons in place, held, while a newly opened image is looked up", async () => {
    renderProject(projectOf(3));
    await vi.waitFor(() =>
      expect(screen.getByTestId("project-delete")).toBeEnabled(),
    );
    fireEvent.click(screen.getAllByTestId("project-tile")[1]);
    // The lookup has not answered yet: taking the row away here moves the sheet.
    expect(screen.getByTestId("project-delete")).toBeDisabled();
    await vi.waitFor(() =>
      expect(screen.getByTestId("project-delete")).toBeEnabled(),
    );
  });

  it("deletes an image after a confirm, and takes it off the list", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const removeProjectImage = vi.fn(async () => undefined);
    const user = renderProject(projectOf(3), { removeProjectImage });
    await user.click(await screen.findByTestId("project-delete"));
    expect(removeProjectImage).toHaveBeenCalledWith("img0");
    await vi.waitFor(() =>
      expect(screen.getAllByTestId("project-tile")).toHaveLength(2),
    );
    expect(screen.getByTestId("project-count")).toHaveTextContent("2");
    expect(screen.getByTestId("project-toast")).toHaveAttribute(
      "data-failed",
      "false",
    );
  });

  it("deletes nothing when the confirm is declined, and keeps the image when Roboflow refuses", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const removeProjectImage = vi.fn(async () => "busy" as const);
    const user = renderProject(projectOf(3), { removeProjectImage });
    await user.click(await screen.findByTestId("project-delete"));
    expect(removeProjectImage).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await user.click(screen.getByTestId("project-delete"));
    expect(await screen.findByTestId("project-toast")).toHaveAttribute(
      "data-failed",
      "true",
    );
    expect(screen.getAllByTestId("project-tile")).toHaveLength(3);
  });

  it("offers an image this phone uploaded the log's ratings, and drops it once it is sent again", async () => {
    const logged: LoggedUpload = {
      seq: 7,
      at: 1,
      name: "frame-0.jpg",
      project: "ws/proj",
      outcome: "uploaded",
      rating: "wrong",
      imageId: "img0",
      original: true,
      ratings: { wrong: "<w/>", correct: "<c/>" },
    };
    const rate = vi.fn(async () => "requeued" as const);
    const user = renderProject(projectOf(2), { logged, rate });
    expect(screen.queryByTestId("project-rate-wrong")).toBeNull();
    await user.click(await screen.findByTestId("project-rate-correct"));
    expect(rate).toHaveBeenCalledWith(logged, "correct");
    await vi.waitFor(() =>
      expect(screen.getAllByTestId("project-tile")).toHaveLength(1),
    );
  });

  it("offers no rating for an image from elsewhere that is already labeled", async () => {
    renderProject(
      vi.fn(
        async (): Promise<ProjectPage> => ({
          images: [{ ...image(0), labels: [{ name: "police", count: 1 }] }],
        }),
      ),
    );
    await screen.findByTestId("project-delete");
    expect(screen.queryByTestId("project-rate-wrong")).toBeNull();
    expect(screen.queryByTestId("project-draw")).toBeNull();
  });

  it("says an image was already labeled when Roboflow keeps what it had", async () => {
    vi.stubGlobal(
      "Image",
      class {
        naturalWidth = 640;
        naturalHeight = 480;
        onload?: () => void;
        set src(_: string) {
          queueMicrotask(() => this.onload?.());
        }
      },
    );
    const labelProjectImage = vi.fn(async () => "conflict" as const);
    const user = renderProject(projectOf(1), {
      labelProjectImage,
      readProjectImage: async () => ({ original: "https://given/o.jpg" }),
    });
    await user.click(await screen.findByTestId("project-rate-wrong"));
    expect(await screen.findByTestId("project-toast")).toHaveAttribute(
      "data-failed",
      "true",
    );
    // Marked as holding nothing, in the full picture's own pixels.
    expect(labelProjectImage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "img0" }),
      { width: 640, height: 480 },
      [],
    );
    vi.unstubAllGlobals();
  });

  it("deletes the image under review after a confirm, and shows the next in its place", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const removeProjectImages = vi.fn(async (ids: readonly string[]) => ({
      removed: [...ids],
    }));
    const user = renderProject(projectOf(3, boxed), { removeProjectImages });
    await user.click(await screen.findByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    await user.click(screen.getByTestId("review-remove"));
    // Declined: nothing is sent.
    expect(removeProjectImages).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await user.click(screen.getByTestId("review-remove"));
    expect(removeProjectImages).toHaveBeenCalledWith(["img0"]);
    await vi.waitFor(() =>
      expect(screen.getByTestId("review-position")).toHaveTextContent("1 / 2"),
    );
    expect(screen.getAllByTestId("project-tile")).toHaveLength(2);
  });

  it("keeps the image under review when Roboflow will not delete it", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = renderProject(projectOf(2, boxed), {
      removeProjectImages: async () => ({ removed: [], failure: "busy" }),
    });
    await user.click(await screen.findByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    await user.click(screen.getByTestId("review-remove"));
    expect(await screen.findByTestId("project-toast")).toHaveAttribute(
      "data-failed",
      "true",
    );
    expect(screen.getByTestId("review-position")).toHaveTextContent("1 / 2");
  });

  it("closes the reviewer once the last image is deleted", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = renderProject(projectOf(1, boxed));
    await user.click(await screen.findByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    await user.click(screen.getByTestId("review-remove"));
    await vi.waitFor(() =>
      expect(screen.queryByTestId("project-review")).toBeNull(),
    );
  });

  it("takes a kept image out of the review, and still has it out after reopening", async () => {
    const user = renderProject(projectOf(3, boxed));
    await user.click(await screen.findByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    await user.click(screen.getByTestId("review-keep"));
    expect(screen.getByTestId("review-position")).toHaveTextContent("1 / 2");
    await user.click(screen.getByTestId("review-close"));
    // Kept, not deleted: the sheet still lists all three.
    expect(screen.getAllByTestId("project-tile")).toHaveLength(3);
    cleanup();
    const again = renderProject(projectOf(3, boxed));
    await again.click(await screen.findByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    expect(screen.getByTestId("review-position")).toHaveTextContent("1 / 2");
  });

  it("puts an image back in the review when its keep is taken off", async () => {
    const user = renderProject(projectOf(2, boxed));
    await user.click(await screen.findByTestId("project-keep"));
    expect(screen.getByTestId("project-keep")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    expect(screen.getByTestId("review-position")).toHaveTextContent("1 / 1");
    await user.click(screen.getByTestId("review-close"));
    await user.click(screen.getAllByTestId("project-tile")[0]);
    await user.click(screen.getByTestId("project-keep"));
    await user.click(screen.getByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    expect(screen.getByTestId("review-position")).toHaveTextContent("1 / 2");
  });

  it("asks Roboflow only about images an earlier visit did not measure", async () => {
    const readProjectImage = vi.fn(async (id: string) => ({
      original: `https://given/${id}.jpg`,
      annotation: {
        width: 100,
        height: 100,
        boxes: [{ label: "police", xmin: 0, ymin: 0, xmax: 10, ymax: 10 }],
      },
    }));
    const user = renderProject(projectOf(3, boxed), { readProjectImage });
    await user.click(await screen.findByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    cleanup();
    // One image is new to the project on the next visit. The image opened on
    // the sheet is always read for its picture, so that one is set aside.
    const again = renderProject(projectOf(4, boxed), { readProjectImage });
    await screen.findByTestId("project-review-open");
    readProjectImage.mockClear();
    await again.click(screen.getByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    expect(readProjectImage.mock.calls.map(([id]) => id)).toEqual(["img3"]);
  });

  it("measures an image again on the next visit when Roboflow did not answer for it", async () => {
    const readProjectImage = vi.fn(async () => undefined);
    const user = renderProject(projectOf(2, boxed), { readProjectImage });
    await user.click(await screen.findByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    cleanup();
    readProjectImage.mockClear();
    const again = renderProject(projectOf(2, boxed), { readProjectImage });
    await again.click(await screen.findByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    expect(readProjectImage).toHaveBeenCalledWith("img0");
  });

  it("puts the review in order of smallest box first", async () => {
    // Later images carry smaller boxes, so the date order is the wrong one.
    const side = (id: string) => 60 - Number(id.replace("img", "")) * 20;
    const user = renderProject(projectOf(3, boxed), {
      readProjectImage: async (id) => ({
        annotation: {
          width: 100,
          height: 100,
          boxes: [
            {
              label: "police",
              xmin: 0,
              ymin: 0,
              xmax: side(id),
              ymax: side(id),
            },
          ],
        },
      }),
    });
    await user.click(await screen.findByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    await user.click(screen.getByTestId("review-close"));
    // Back on the sheet at the image the review opened on: the smallest box.
    expect(
      within(screen.getByTestId("project-detail")).getByText(/frame-2\.jpg/),
    ).toBeInTheDocument();
  });

  it("turns on a sideways swipe and not on a tap", async () => {
    renderProject(projectOf(3, boxed));
    fireEvent.click(await screen.findByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    const stage = screen.getByTestId("review-stage");
    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 200 });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 205 });
    expect(screen.getByTestId("review-position")).toHaveTextContent("1 / 3");
    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 300 });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 100 });
    expect(screen.getByTestId("review-position")).toHaveTextContent("2 / 3");
    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 100 });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 300 });
    expect(screen.getByTestId("review-position")).toHaveTextContent("1 / 3");
  });

  it("reads the whole project, page after page, and draws more as the sheet's end comes into view", async () => {
    // jsdom has no IntersectionObserver; this one reports when it is told to.
    const reach: (() => void)[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(report: (entries: { isIntersecting: boolean }[]) => void) {
          reach.push(() => report([{ isIntersecting: true }]));
        }
        observe() {}
        disconnect() {}
      },
    );
    const readProject = projectOf(PROJECT_PAGE_SIZE + 2);
    renderProject(readProject);
    const first = await screen.findAllByTestId("project-tile");
    expect(screen.getByTestId("project-count")).toHaveTextContent(
      String(PROJECT_PAGE_SIZE + 2),
    );
    expect(readProject).toHaveBeenLastCalledWith(
      PROJECT_PAGE_SIZE,
      PROJECT_PAGE_SIZE,
    );
    expect(first.length).toBeLessThan(PROJECT_PAGE_SIZE + 2);
    act(() => reach.at(-1)?.());
    expect(screen.getAllByTestId("project-tile")).toHaveLength(
      PROJECT_PAGE_SIZE + 2,
    );
    // Nothing left to draw, so nothing left to reach.
    expect(screen.queryByTestId("project-sheet-end")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("never lists an image twice when a page overlaps the last", async () => {
    // Roboflow's order can shift under a listing as uploads land.
    const readProject = vi.fn(
      async (offset: number): Promise<ProjectPage> => ({
        total: PROJECT_PAGE_SIZE + 10,
        images: Array.from(
          { length: offset === 0 ? PROJECT_PAGE_SIZE : 10 },
          (_, index) =>
            image(offset === 0 ? index : index + PROJECT_PAGE_SIZE - 5),
        ),
      }),
    );
    renderProject(readProject);
    await screen.findAllByTestId("project-tile");
    expect(screen.getByTestId("project-count")).toHaveTextContent(
      String(PROJECT_PAGE_SIZE + 5),
    );
  });

  it("shows nothing half read when a later page fails", async () => {
    const readProject = vi.fn(
      async (offset: number): Promise<ProjectPage> =>
        offset === 0
          ? {
              total: PROJECT_PAGE_SIZE * 2,
              images: Array.from({ length: PROJECT_PAGE_SIZE }, (_, index) =>
                image(index),
              ),
            }
          : { failure: "busy" },
    );
    renderProject(readProject);
    expect(await screen.findByTestId("project-failure")).toBeInTheDocument();
    // A sheet sorted over half the project would put the wrong image first.
    expect(screen.queryByTestId("project-tile")).toBeNull();
  });

  it("turns the sheet over from newest first to oldest first", async () => {
    const user = renderProject(projectOf(3, boxed));
    await screen.findAllByTestId("project-tile");
    const detail = () => within(screen.getByTestId("project-detail"));
    expect(detail().getByText(/frame-0\.jpg/)).toBeInTheDocument();
    await user.click(screen.getByTestId("project-order"));
    expect(detail().getByText(/frame-2\.jpg/)).toBeInTheDocument();
    await user.click(screen.getByTestId("project-order"));
    expect(detail().getByText(/frame-0\.jpg/)).toBeInTheDocument();
  });

  it("draws the boxes annotated on the opened image, and crops to them under review", async () => {
    const user = renderProject(projectOf(2, boxed), {
      readProjectImage: async (id) => ({
        original: `https://given/${id}.jpg`,
        annotation: {
          width: 100,
          height: 100,
          boxes: Array.from({ length: id === "img0" ? 1 : 3 }, () => ({
            label: "police",
            xmin: 10,
            ymin: 10,
            xmax: 50,
            ymax: 50,
          })),
        },
      }),
    });
    const boxesIn = (testId: string) =>
      within(screen.getByTestId(testId))
        .queryByTestId("annotation-boxes")
        ?.querySelectorAll("rect");
    await vi.waitFor(() => expect(boxesIn("project-detail")).toHaveLength(1));
    // The reviewer shows what is boxed instead, at the model's resolution:
    // a 40px box of a 100px picture is 205 of the model's 512.
    await user.click(screen.getByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    const crop = await screen.findByTestId("review-crop");
    expect(crop).toHaveAttribute("width", "205");
    expect(screen.queryByTestId("review-picture")).toBeNull();
    // One box is the whole view and gets no outline; several each get one.
    expect(screen.queryByTestId("review-boxes")).toBeNull();
    swipe(1);
    await vi.waitFor(() =>
      expect(
        screen.getByTestId("review-boxes").querySelectorAll("rect"),
      ).toHaveLength(3),
    );
  });

  it("fits the crop around every box, clipped to the picture", () => {
    expect(
      detectionCrop({
        width: 1000,
        height: 500,
        boxes: [
          { label: "police", xmin: 100, ymin: 100, xmax: 300, ymax: 200 },
          // Runs off the right edge.
          { label: "police", xmin: 800, ymin: 50, xmax: 1100, ymax: 150 },
        ],
      }),
    ).toMatchObject({ sx: 100, sy: 50, sw: 900, sh: 150 });
  });

  it("has no crop for a picture with nothing boxed, or a box with no area", () => {
    expect(detectionCrop({ width: 10, height: 10, boxes: [] })).toBeUndefined();
    expect(
      detectionCrop({
        width: 10,
        height: 10,
        boxes: [{ label: "x", xmin: 5, ymin: 5, xmax: 5, ymax: 9 }],
      }),
    ).toBeUndefined();
  });

  it("reviews only the images with something boxed on them", async () => {
    const user = renderProject(
      projectOf(6, (index) => (index % 2 === 0 ? image(index) : boxed(index))),
    );
    expect(await screen.findAllByTestId("project-tile")).toHaveLength(6);
    await user.click(screen.getByTestId("project-review-open"));
    await screen.findByTestId("review-position");
    expect(screen.getByTestId("review-position")).toHaveTextContent("1 / 3");
    swipe(1);
    await user.click(screen.getByTestId("review-close"));
    // Back on the sheet at the second boxed image, which is the fourth tile.
    expect(
      within(screen.getByTestId("project-detail")).getByText(/frame-3\.jpg/),
    ).toBeInTheDocument();
  });

  it("lists only the images with something boxed while the filter is on", async () => {
    const user = renderProject(
      projectOf(6, (index) => (index % 2 === 0 ? image(index) : boxed(index))),
    );
    expect(await screen.findAllByTestId("project-tile")).toHaveLength(6);
    await user.click(screen.getByTestId("project-annotated"));
    expect(screen.getAllByTestId("project-tile")).toHaveLength(3);
    expect(screen.getByTestId("project-count")).toHaveTextContent("3");
    // The first of them is opened, not the unboxed image that was.
    expect(
      within(screen.getByTestId("project-detail")).getByText(/frame-1\.jpg/),
    ).toBeInTheDocument();
    await user.click(screen.getByTestId("project-annotated"));
    expect(screen.getAllByTestId("project-tile")).toHaveLength(6);
  });

  it("keeps the filter reachable when it leaves nothing to list", async () => {
    const user = renderProject(projectOf(2));
    await user.click(await screen.findByTestId("project-annotated"));
    expect(screen.queryByTestId("project-tile")).toBeNull();
    await user.click(screen.getByTestId("project-annotated"));
    expect(screen.getAllByTestId("project-tile")).toHaveLength(2);
  });

  it("offers no review when nothing in the project is boxed", async () => {
    renderProject(projectOf(3));
    await screen.findAllByTestId("project-tile");
    expect(screen.queryByTestId("project-review-open")).toBeNull();
  });

  it("asks Roboflow nothing until uploads are set up", () => {
    const readProject = projectOf(3);
    renderProject(readProject, { configured: false });
    expect(readProject).not.toHaveBeenCalled();
  });
});
