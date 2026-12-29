import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  IMPORT_SCAN_MS_KEY,
  PictureImport,
  readScanEstimate,
  squareSlide,
} from "@/components/PictureImport";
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
          cut={async (picture) => picture}
        />
      </SampleUploadProvider>
    </SettingsProvider>,
  );
  return { addPicture, onClose };
};

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("readScanEstimate", () => {
  it("falls back until a scan has been timed, and ignores a stored value that is not a time", () => {
    const fallback = readScanEstimate();
    window.localStorage.setItem(IMPORT_SCAN_MS_KEY, "nonsense");
    expect(readScanEstimate()).toBe(fallback);
    window.localStorage.setItem(IMPORT_SCAN_MS_KEY, "-5");
    expect(readScanEstimate()).toBe(fallback);
  });

  it("is what the last finished scan took", async () => {
    renderImport();
    await screen.findByTestId("box-editor");
    expect(window.localStorage.getItem(IMPORT_SCAN_MS_KEY)).not.toBeNull();
    expect(readScanEstimate()).toBe(
      Number(window.localStorage.getItem(IMPORT_SCAN_MS_KEY)),
    );
  });
});

describe("squareSlide", () => {
  it("centers the square on the point", () => {
    expect(squareSlide(0.5, 0.5)).toBeCloseTo(0.5);
    expect(squareSlide(0.4, 0.5)).toBeCloseTo(0.3);
  });

  it("stops the square at either end of the picture", () => {
    expect(squareSlide(0.05, 0.5)).toBe(0);
    expect(squareSlide(0.99, 0.5)).toBe(1);
  });

  it("has nowhere to slide a square as long as the picture", () => {
    expect(squareSlide(0.7, 1)).toBe(0);
  });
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

  it("uploads a picture with nothing boxed, as one with nothing to detect", async () => {
    const { addPicture, onClose } = renderImport({ found: [] });
    fireEvent.click(await screen.findByTestId("box-editor-save"));
    await vi.waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
    expect(addPicture).toHaveBeenCalledWith(expect.anything(), FILE, []);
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

  it("asks which square to keep of a picture that is not square", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 2_000, height: 1_000, close: () => {} })),
    );
    renderImport();
    const square = await screen.findByTestId("picture-import-square");
    // Half the picture's width, starting from its middle.
    expect(square.style.width).toBe("50%");
    expect(square.style.left).toBe("25%");
    expect(screen.queryByTestId("box-editor")).toBeNull();
    fireEvent.click(screen.getByTestId("picture-import-frame-next"));
    expect(await screen.findByTestId("box-editor")).toBeDefined();
  });

  it("skips that step for a picture that is square already", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 800, height: 800, close: () => {} })),
    );
    renderImport();
    expect(await screen.findByTestId("box-editor")).toBeDefined();
    expect(screen.queryByTestId("picture-import-frame")).toBeNull();
  });
});
