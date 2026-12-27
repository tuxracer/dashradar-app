import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CameraPreview } from "@/components/CameraPreview";

afterEach(() => {
  vi.restoreAllMocks();
});

const createSource = (stream: MediaStream | null): HTMLVideoElement => {
  const source = document.createElement("video");
  source.srcObject = stream;
  return source;
};

describe("CameraPreview", () => {
  it("plays the source's stream in its own muted video", () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();
    const stream = { id: "fake-stream" } as unknown as MediaStream;
    const { container } = render(
      <CameraPreview source={createSource(stream)} />,
    );
    const video = container.querySelector("video");
    expect(video?.srcObject).toBe(stream);
    expect(video?.muted).toBe(true);
    expect(play).toHaveBeenCalled();
  });

  it("detaches the stream on unmount", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const stream = { id: "fake-stream" } as unknown as MediaStream;
    const { container, unmount } = render(
      <CameraPreview source={createSource(stream)} />,
    );
    const video = container.querySelector("video");
    unmount();
    expect(video?.srcObject).toBeNull();
  });

  // A stream minted via captureStream is the preview's own; leaving its
  // tracks running keeps the capture tap on the source element alive after
  // the preview is gone, and each remount leaks another one.
  it("stops the tracks of a stream it minted via captureStream", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const stop = vi.fn();
    const stream = {
      getTracks: () => [{ stop }, { stop }],
    } as unknown as MediaStream;
    const source = createSource(null) as HTMLVideoElement & {
      captureStream: () => MediaStream;
    };
    source.captureStream = () => stream;
    const { container, unmount } = render(<CameraPreview source={source} />);
    expect(container.querySelector("video")?.srcObject).toBe(stream);
    unmount();
    expect(stop).toHaveBeenCalledTimes(2);
  });

  // Guard test (cannot fail against the pre-fix code, which stopped nothing):
  // the camera path's stream belongs to the engine, so teardown must not
  // stop it out from under the detector.
  it("leaves a borrowed camera stream running on unmount", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const stop = vi.fn();
    const stream = {
      getTracks: () => [{ stop }],
    } as unknown as MediaStream;
    const { unmount } = render(<CameraPreview source={createSource(stream)} />);
    unmount();
    expect(stop).not.toHaveBeenCalled();
  });

  it("stays idle when the source has no stream yet", () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();
    const { container } = render(<CameraPreview source={createSource(null)} />);
    // jsdom reports a never-assigned srcObject as undefined rather than the
    // spec's null; either way no stream was attached.
    expect(container.querySelector("video")?.srcObject).toBeFalsy();
    expect(play).not.toHaveBeenCalled();
  });

  // An object-cover video in a square container is the centered square of the
  // feed, which is what the preview is for.
  it("cover-crops the feed to the centered square", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const stream = { id: "fake-stream" } as unknown as MediaStream;
    const { container, getByTestId } = render(
      <CameraPreview source={createSource(stream)} />,
    );
    expect(getByTestId("camera-preview")).toHaveClass("aspect-square");
    expect(container.querySelector("video")).toHaveClass("object-cover");
  });
});
