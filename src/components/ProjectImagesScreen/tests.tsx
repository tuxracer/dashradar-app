import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectImagesScreen } from "@/components/ProjectImagesScreen";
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
  created: Date.UTC(2026, 11, 26, 12, index % 60),
  split: "train",
  tags: ["dashradar"],
  labels: [],
  rating: "unrated",
});

const SNAPSHOT = {
  awaitingVerdict: 0,
  queued: 0,
  uploaded: 0,
  landed: { correct: 0, wrong: 0, unrated: 0, drawn: 0 },
};

/** Renders the screen over a project answered by `readProject`. */
const renderProject = (
  readProject: RoboflowUploader["readProject"],
  {
    configured = true,
    readProjectImageUrls = async () => undefined,
    logged,
    rate = async () => "rejected",
    labelProjectImage = async () => "rejected",
    removeProjectImage = async () => undefined,
    removeLogged = async () => undefined,
  }: {
    configured?: boolean;
    readProjectImageUrls?: RoboflowUploader["readProjectImageUrls"];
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
    readProjectImageUrls,
    findLogged: async () => logged,
    rate,
    labelProjectImage,
    removeProjectImage,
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
const projectOf = (count: number) =>
  vi.fn(
    async (offset: number, limit: number): Promise<ProjectPage> => ({
      total: count,
      images: Array.from(
        { length: Math.max(0, Math.min(limit, count - offset)) },
        (_, index) => image(offset + index),
      ),
    }),
  );

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("ProjectImagesScreen", () => {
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

  it("reads the next page from where the last one ended, and adds to the list", async () => {
    const readProject = projectOf(PROJECT_PAGE_SIZE + 2);
    const user = renderProject(readProject);
    expect(await screen.findAllByTestId("project-tile")).toHaveLength(
      PROJECT_PAGE_SIZE,
    );
    await user.click(screen.getByTestId("project-more"));
    expect(await screen.findAllByTestId("project-tile")).toHaveLength(
      PROJECT_PAGE_SIZE + 2,
    );
    expect(readProject).toHaveBeenLastCalledWith(
      PROJECT_PAGE_SIZE,
      PROJECT_PAGE_SIZE,
    );
    expect(screen.queryByTestId("project-more")).toBeNull();
  });

  it("never lists an image twice when a page overlaps the last", async () => {
    // Roboflow's order can shift under a listing as uploads land.
    const readProject = vi.fn(
      async (offset: number): Promise<ProjectPage> => ({
        images: Array.from({ length: PROJECT_PAGE_SIZE }, (_, index) =>
          image(offset === 0 ? index : index + PROJECT_PAGE_SIZE - 5),
        ),
      }),
    );
    const user = renderProject(readProject);
    await screen.findAllByTestId("project-tile");
    await user.click(screen.getByTestId("project-more"));
    await vi.waitFor(() =>
      expect(screen.getAllByTestId("project-tile")).toHaveLength(
        PROJECT_PAGE_SIZE * 2 - 5,
      ),
    );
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

  it("keeps the images already listed when a later page fails", async () => {
    const readProject = vi.fn(
      async (offset: number): Promise<ProjectPage> =>
        offset === 0
          ? {
              images: Array.from({ length: PROJECT_PAGE_SIZE }, (_, index) =>
                image(index),
              ),
            }
          : { failure: "busy" },
    );
    const user = renderProject(readProject);
    await screen.findAllByTestId("project-tile");
    await user.click(screen.getByTestId("project-more"));
    expect(await screen.findByTestId("project-failure")).toBeInTheDocument();
    expect(screen.getAllByTestId("project-tile")).toHaveLength(
      PROJECT_PAGE_SIZE,
    );
  });

  it("shows the opened image from the address Roboflow gives, then the next when one fails", async () => {
    renderProject(
      vi.fn(
        async (): Promise<ProjectPage> => ({
          images: [{ ...image(0), thumbnail: "https://built/thumb.jpg" }],
        }),
      ),
      {
        readProjectImageUrls: async () => ({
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
          images: [{ ...image(0), labels: ["police"] }],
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
      readProjectImageUrls: async () => ({ original: "https://given/o.jpg" }),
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

  it("asks Roboflow nothing until uploads are set up", () => {
    const readProject = projectOf(3);
    renderProject(readProject, { configured: false });
    expect(readProject).not.toHaveBeenCalled();
  });
});
