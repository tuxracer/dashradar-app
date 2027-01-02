import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostRecording } from "@/components/HostRecording";
import type { DriveRecorder, RecorderSnapshot } from "@/lib/driveRecorder";

afterEach(() => {
  window.localStorage.clear();
});

const OFF: RecorderSnapshot = { status: "off" };

const fakeRecorder = (): DriveRecorder => ({
  getSnapshot: () => OFF,
  subscribe: () => () => undefined,
  setStream: vi.fn(),
  setEnabled: vi.fn(),
  setMinutes: vi.fn(),
  setMaxVideos: vi.fn(),
  list: vi.fn(async () => []),
  read: vi.fn(async () => undefined),
  save: vi.fn(async () => 0),
  erase: vi.fn(async () => undefined),
  destroy: vi.fn(),
});

const STREAM = {} as unknown as MediaStream;

/** A video element reporting `width`, which jsdom otherwise fixes at 0. */
const videoOf = (width: number) => {
  const video = document.createElement("video");
  let videoWidth = width;
  Object.defineProperty(video, "videoWidth", { get: () => videoWidth });
  return {
    video,
    resizeTo: (next: number) => {
      videoWidth = next;
      video.dispatchEvent(new Event("resize"));
    },
  };
};

describe("HostRecording", () => {
  it("hands over the stream only once it has a frame size", async () => {
    const recorder = fakeRecorder();
    const { video, resizeTo } = videoOf(0);
    render(
      <HostRecording
        videoElement={video}
        videoStream={STREAM}
        createRecorder={() => recorder}
      />,
    );
    await act(async () => undefined);
    expect(recorder.setStream).not.toHaveBeenCalled();

    resizeTo(960);
    expect(recorder.setStream).toHaveBeenLastCalledWith(STREAM);
  });

  it("takes the stream back when the phone stops sending it", async () => {
    const recorder = fakeRecorder();
    const { video } = videoOf(960);
    const { rerender } = render(
      <HostRecording
        videoElement={video}
        videoStream={STREAM}
        createRecorder={() => recorder}
      />,
    );
    await act(async () => undefined);
    expect(recorder.setStream).toHaveBeenLastCalledWith(STREAM);

    rerender(
      <HostRecording
        videoElement={undefined}
        videoStream={undefined}
        createRecorder={() => recorder}
      />,
    );
    expect(recorder.setStream).toHaveBeenLastCalledWith(undefined);
  });

  it("keeps the switch across a reload", async () => {
    const first = fakeRecorder();
    const { unmount } = render(
      <HostRecording
        videoElement={undefined}
        videoStream={undefined}
        createRecorder={() => first}
      />,
    );
    expect(first.setEnabled).toHaveBeenLastCalledWith(false);
    await userEvent.click(screen.getByRole("button", { name: /save video/i }));
    expect(first.setEnabled).toHaveBeenLastCalledWith(true);
    unmount();

    const second = fakeRecorder();
    render(
      <HostRecording
        videoElement={undefined}
        videoStream={undefined}
        createRecorder={() => second}
      />,
    );
    expect(second.setEnabled).toHaveBeenLastCalledWith(true);
  });
});
