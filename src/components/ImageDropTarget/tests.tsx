import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageDropTarget } from "@/components/ImageDropTarget";
import { SampleUploadProvider } from "@/context/SampleUploadContext";
import { SettingsProvider, STORAGE_KEY } from "@/context/SettingsContext";
import {
  createRoboflowUploader,
  type RoboflowUploader,
} from "@/lib/roboflowUpload";

/** An uploader that never touches storage, with picture sends recorded. */
const fakeUploader = (outcome: "rated" | "offline" = "rated") => {
  const uploader = createRoboflowUploader({
    store: {
      put: async () => {},
      remove: async () => {},
      first: async () => undefined,
      count: async () => 0,
    },
    log: {} as never,
  });
  const addPicture = vi.fn<RoboflowUploader["addPicture"]>(async () => outcome);
  return { uploader: { ...uploader, addPicture }, addPicture };
};

/** Drops a picture on the window; false means the default was cancelled. */
const dropPicture = (name = "car.png") => {
  const file = new File(["x"], name, { type: "image/png" });
  const event = new Event("drop", { cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { files: [file] } });
  let kept = true;
  act(() => {
    kept = window.dispatchEvent(event);
  });
  return { file, kept };
};

const renderTarget = (
  settings: Record<string, unknown>,
  uploader: RoboflowUploader,
) => {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  return render(
    <SettingsProvider>
      <SampleUploadProvider createUploader={() => uploader}>
        <ImageDropTarget />
      </SampleUploadProvider>
    </SettingsProvider>,
  );
};

/** A project and key, with the camera upload switch left off. */
const CONFIGURED = {
  developerOptions: true,
  roboflowProject: "ws/proj",
  roboflowApiKey: "KEY",
};

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:mock/picture");
  // jsdom cannot decode a picture, which the pre-scan reads as nothing found.
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => Promise.reject(new Error("no decoder"))),
  );
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("ImageDropTarget", () => {
  it("opens the drawing screen with camera uploads switched off", async () => {
    renderTarget(CONFIGURED, fakeUploader().uploader);
    dropPicture();
    expect(await screen.findByTestId("box-editor")).toBeDefined();
  });

  it("ignores a picture while no project is set, but still cancels the drop", () => {
    renderTarget(
      { ...CONFIGURED, roboflowProject: "" },
      fakeUploader().uploader,
    );
    expect(dropPicture().kept).toBe(false);
    expect(screen.queryByTestId("picture-import")).toBeNull();
  });

  it("sends nothing and lets the picture go on cancel", async () => {
    const { uploader, addPicture } = fakeUploader();
    renderTarget(CONFIGURED, uploader);
    dropPicture();
    fireEvent.click(await screen.findByTestId("box-editor-cancel"));
    expect(screen.queryByTestId("picture-import")).toBeNull();
    expect(addPicture).not.toHaveBeenCalled();
  });

  it("keeps the picture being drawn on when another is dropped", () => {
    renderTarget(CONFIGURED, fakeUploader().uploader);
    dropPicture();
    dropPicture("other.png");
    // One decode, for the first picture's scan: the second never opened.
    expect(createImageBitmap).toHaveBeenCalledTimes(1);
  });
});
