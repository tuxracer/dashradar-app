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
