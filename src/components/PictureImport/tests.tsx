import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PictureImport } from "@/components/PictureImport";
import { SampleUploadProvider } from "@/context/SampleUploadContext";
import { SettingsProvider, STORAGE_KEY } from "@/context/SettingsContext";
import { createRoboflowUploader } from "@/lib/roboflowUpload";
import type { RoboflowUploader, UploadFailure } from "@/lib/roboflowUpload";
import type { NormalizedBox } from "@/types";

const FOUND = [{ xmin: 0.2, ymin: 0.2, xmax: 0.5, ymax: 0.5 }];
const FILE = new File(["x"], "car.png", { type: "image/png" });

const renderImport = ({
  found = FOUND,
  outcome = "rated",
}: {
  found?: readonly NormalizedBox[] | Promise<NormalizedBox[]>;
  outcome?: "rated" | UploadFailure;
} = {}) => {
  const addPicture = vi.fn<RoboflowUploader["addPicture"]>(async () => outcome);
  const uploader = {
    ...createRoboflowUploader({
      store: {
        put: async () => {},
        remove: async () => {},
        first: async () => undefined,
        count: async () => 0,
      },
      log: {} as never,
    }),
    addPicture,
  };
  const onClose = vi.fn();
  window.localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      developerOptions: true,
      roboflowProject: "ws/proj",
      roboflowApiKey: "KEY",
    }),
  );
  render(
    <SettingsProvider>
      <SampleUploadProvider createUploader={() => uploader}>
        <PictureImport
          file={FILE}
          onClose={onClose}
          scan={async () => [...(await found)]}
        />
      </SampleUploadProvider>
    </SettingsProvider>,
  );
  return { addPicture, onClose };
};

afterEach(() => {
  window.localStorage.clear();
});

describe("PictureImport", () => {
  it("starts from the boxes the detector found and uploads them", async () => {
    const { addPicture, onClose } = renderImport();
    fireEvent.click(await screen.findByTestId("box-editor-save"));
    await vi.waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
    expect(addPicture).toHaveBeenCalledWith(expect.anything(), FILE, FOUND);
  });

  it("opens with nothing drawn when the detector finds nothing", async () => {
    renderImport({ found: [] });
    expect(
      (await screen.findByTestId("box-editor-count")).textContent,
    ).toContain("0");
  });

  it("can be drawn on by hand without waiting for the detector", async () => {
    renderImport({ found: new Promise(() => {}) });
    fireEvent.click(await screen.findByTestId("picture-import-skip"));
    expect(screen.getByTestId("box-editor")).toBeDefined();
  });

  it("stays open and says why when the upload fails", async () => {
    const { onClose } = renderImport({ outcome: "unauthorized" });
    fireEvent.click(await screen.findByTestId("box-editor-save"));
    expect(await screen.findByText(/API key/)).toBeDefined();
    expect(onClose).not.toHaveBeenCalled();
  });
});
