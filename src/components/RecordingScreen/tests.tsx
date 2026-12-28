import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecordingScreen } from "@/components/RecordingScreen";
import { RecordingProvider } from "@/context/RecordingContext";
import { SettingsProvider, STORAGE_KEY } from "@/context/SettingsContext";
import type { DriveRecorder, RecorderSnapshot } from "@/lib/driveRecorder";
import { MS_PER_MINUTE, recordingAmount } from "@/lib/driveRecorder";
import type { RecordedSegment } from "@/lib/recordingStore";

beforeEach(() => {
  // jsdom implements neither, and a clip is played from an object URL.
  URL.createObjectURL = vi.fn(() => "blob:mock/clip");
  URL.revokeObjectURL = vi.fn();
});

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
    setMaxVideos: vi.fn(),
    list: vi.fn(async () => clips),
    read: vi.fn(async () => new Blob(["video"])),
    save: vi.fn(async () => clips.length),
    erase: vi.fn(async (only?: number) => {
      clips = clips.filter(({ id }) => only !== undefined && id !== only);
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

  // The browser reports a download in a notification that is easy to miss, so
  // the screen has to say where the files went.
  it("says where the video went once it is saved", async () => {
    const user = renderScreen(fakeRecorder([CLIP]));
    expect(screen.queryByTestId("recording-saved-notice")).toBeNull();
    await user.click(await screen.findByTestId("recording-save"));
    expect(
      await screen.findByTestId("recording-saved-notice"),
    ).toBeInTheDocument();
  });

  it("plays a clip in the app and saves that clip alone", async () => {
    const recorder = fakeRecorder([CLIP]);
    const user = renderScreen(recorder);
    await user.click(await screen.findByTestId("recording-clip"));
    expect(await screen.findByTestId("clip-video")).toBeInTheDocument();
    expect(recorder.read).toHaveBeenCalledWith(CLIP.id);
    await user.click(screen.getByTestId("clip-save"));
    expect(recorder.save).toHaveBeenCalledWith(CLIP.id);
  });

  it("deletes the clip in view only after a confirm that says how big it is", async () => {
    const recorder = fakeRecorder([CLIP, { ...CLIP, id: 2 }]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = renderScreen(recorder);
    // Newest first, so the second row is the older clip.
    await user.click((await screen.findAllByTestId("recording-clip"))[1]);
    await user.click(await screen.findByTestId("clip-delete"));
    expect(recorder.erase).not.toHaveBeenCalled();
    expect(confirm.mock.calls[0][0]).toContain(
      recordingAmount(CLIP.durationMs, CLIP.bytes),
    );
    confirm.mockReturnValue(true);
    await user.click(screen.getByTestId("clip-delete"));
    expect(recorder.erase).toHaveBeenCalledWith(CLIP.id);
    await vi.waitFor(() =>
      expect(screen.getAllByTestId("recording-clip")).toHaveLength(1),
    );
    expect(screen.queryByTestId("clip-delete")).toBeNull();
  });

  it("releases the clip's object URL when the player closes", async () => {
    const user = renderScreen(fakeRecorder([CLIP]));
    await user.click(await screen.findByTestId("recording-clip"));
    await screen.findByTestId("clip-video");
    await user.click(screen.getByTestId("clip-back"));
    expect(screen.queryByTestId("clip-video")).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:mock/clip");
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
