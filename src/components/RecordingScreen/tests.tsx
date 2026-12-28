import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecordingScreen } from "@/components/RecordingScreen";
import { RecordingProvider } from "@/context/RecordingContext";
import { SettingsProvider, STORAGE_KEY } from "@/context/SettingsContext";
import type { DriveRecorder, RecorderSnapshot } from "@/lib/driveRecorder";
import { MS_PER_MINUTE } from "@/lib/driveRecorder";
import type { RecordedSegment } from "@/lib/recordingStore";

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

const CLIP: RecordedSegment = {
  id: 1,
  mimeType: "video/mp4",
  bytes: 120_000_000,
  durationMs: 2 * MS_PER_MINUTE,
};

/** A recorder that holds `kept` and reports `snapshot`, recording nothing. */
const fakeRecorder = (
  kept: RecordedSegment[],
  snapshot: RecorderSnapshot = { status: "off" },
) => {
  let clips = kept;
  const recorder: DriveRecorder = {
    getSnapshot: () => snapshot,
    subscribe: () => () => undefined,
    setStream: vi.fn(),
    setEnabled: vi.fn(),
    setMinutes: vi.fn(),
    list: vi.fn(async () => clips),
    save: vi.fn(async () => clips.length),
    erase: vi.fn(async () => {
      clips = [];
    }),
    destroy: vi.fn(),
  };
  return recorder;
};

const renderScreen = (recorder: DriveRecorder, recording = false) => {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ recording }));
  render(
    <SettingsProvider>
      <RecordingProvider createRecorder={() => recorder}>
        <RecordingScreen onClose={() => undefined} />
      </RecordingProvider>
    </SettingsProvider>,
  );
  return userEvent.setup();
};

describe("RecordingScreen", () => {
  // Switching recording off after an incident must not hide the video of it.
  it("offers video already kept while recording is off", async () => {
    renderScreen(fakeRecorder([CLIP]));
    expect(await screen.findByTestId("recording-save")).toBeInTheDocument();
    expect(screen.queryByText("Video length")).not.toBeInTheDocument();
  });

  it("offers nothing to save when nothing is kept", async () => {
    const recorder = fakeRecorder([]);
    renderScreen(recorder, true);
    await vi.waitFor(() => expect(recorder.list).toHaveBeenCalled());
    expect(screen.queryByTestId("recording-save")).toBeNull();
  });

  it("erases only after the confirm is accepted", async () => {
    const recorder = fakeRecorder([CLIP]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = renderScreen(recorder);
    await user.click(await screen.findByTestId("recording-erase"));
    expect(recorder.erase).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await user.click(screen.getByTestId("recording-erase"));
    expect(recorder.erase).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(screen.queryByTestId("recording-save")).toBeNull(),
    );
  });

  it("says why when recording is on and not happening", async () => {
    renderScreen(
      fakeRecorder([], { status: "failed", failure: "storage" }),
      true,
    );
    expect(await screen.findByTestId("recording-problem")).toBeInTheDocument();
  });

  it("says nothing about a problem while recording is off", () => {
    renderScreen(fakeRecorder([], { status: "failed", failure: "storage" }));
    expect(screen.queryByTestId("recording-problem")).toBeNull();
  });
});
