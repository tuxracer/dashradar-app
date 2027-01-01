import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TapToSaveFrame } from "@/components/TapToSaveFrame";

const saveCurrentFrame = vi.fn(() => Promise.resolve(true));
let settings = { tapToSaveFrame: true, settingsOpen: false };

vi.mock("@/context/DetectionContext", () => ({
  useDetection: () => ({ saveCurrentFrame }),
}));
vi.mock("@/context/SettingsContext", () => ({
  useSettings: () => settings,
}));

afterEach(() => {
  saveCurrentFrame.mockClear();
  settings = { tapToSaveFrame: true, settingsOpen: false };
});

const renderWithControls = () =>
  render(
    <>
      <div data-testid="glass" />
      <button type="button">gear</button>
      <TapToSaveFrame />
    </>,
  );

describe("TapToSaveFrame", () => {
  it("saves the frame on a tap anywhere and says so", async () => {
    renderWithControls();
    fireEvent.click(screen.getByTestId("glass"));
    expect(saveCurrentFrame).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByText(/saved/i)).toBeInTheDocument());
  });

  it("leaves a tap on a control to the control", () => {
    renderWithControls();
    fireEvent.click(screen.getByText("gear"));
    expect(saveCurrentFrame).not.toHaveBeenCalled();
  });

  it("says when there was no frame to save", async () => {
    saveCurrentFrame.mockResolvedValueOnce(false);
    renderWithControls();
    fireEvent.click(screen.getByTestId("glass"));
    await waitFor(() =>
      expect(screen.getByText(/no frame/i)).toBeInTheDocument(),
    );
  });

  /** A 1000x500 element at the origin showing a square picture, as a fit would. */
  const renderWithFeed = () => {
    renderWithControls();
    const video = document.createElement("video");
    video.setAttribute("data-feed-picture", "");
    Object.defineProperties(video, {
      videoWidth: { value: 800 },
      videoHeight: { value: 800 },
    });
    video.getBoundingClientRect = () => new DOMRect(0, 0, 1_000, 500);
    document.body.append(video);
    return video;
  };

  it("saves on a tap on the picture a view is showing", () => {
    const video = renderWithFeed();
    fireEvent.click(video, { clientX: 500, clientY: 250 });
    video.remove();
    expect(saveCurrentFrame).toHaveBeenCalledTimes(1);
  });

  it("ignores a tap on the bars beside a fitted picture", () => {
    const video = renderWithFeed();
    // Inside the element, left of the 500px square centered in it.
    fireEvent.click(video, { clientX: 100, clientY: 250 });
    fireEvent.click(screen.getByTestId("glass"), {
      clientX: 900,
      clientY: 250,
    });
    video.remove();
    expect(saveCurrentFrame).not.toHaveBeenCalled();
  });

  it("does nothing while the option is off", () => {
    settings = { tapToSaveFrame: false, settingsOpen: false };
    renderWithControls();
    fireEvent.click(screen.getByTestId("glass"));
    expect(saveCurrentFrame).not.toHaveBeenCalled();
  });

  it("does nothing behind the settings panel", () => {
    // Settings rows are full of taps that are not on a control.
    settings = { tapToSaveFrame: true, settingsOpen: true };
    renderWithControls();
    fireEvent.click(screen.getByTestId("glass"));
    expect(saveCurrentFrame).not.toHaveBeenCalled();
  });
});
