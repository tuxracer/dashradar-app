import { describe, expect, it, vi } from "vitest";
import { createModelFrameTap } from ".";

const bitmap = (width: number, height: number) =>
  // Only the size is read; the surface below stands in for the drawing.
  ({ width, height }) as ImageBitmap;

const harness = () => {
  const drawImage = vi.fn();
  const picture = {} as CanvasImageSource;
  const tap = createModelFrameTap({
    createSurface: () => ({ picture, context: { drawImage } }),
  });
  return { tap, drawImage, picture };
};

describe("createModelFrameTap", () => {
  it("copies nothing while nobody is watching", () => {
    const { tap, drawImage } = harness();
    tap.posted({ frame: bitmap(1920, 1080), cropped: false });
    tap.answered();
    expect(drawImage).not.toHaveBeenCalled();
  });

  it("hands the picture on only once its frame is answered", () => {
    const { tap, picture } = harness();
    const listener = vi.fn();
    tap.subscribe(listener);
    tap.posted({ frame: bitmap(512, 512), cropped: true });
    expect(listener).not.toHaveBeenCalled();
    tap.answered();
    expect(listener).toHaveBeenCalledExactlyOnceWith(picture);
  });

  it("says nothing for an answer with no frame behind it", () => {
    const { tap } = harness();
    const listener = vi.fn();
    tap.subscribe(listener);
    tap.answered();
    tap.posted({ frame: bitmap(512, 512), cropped: true });
    tap.answered();
    tap.answered();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("cuts the scanned square out of a whole frame", () => {
    const { tap, drawImage } = harness();
    tap.subscribe(vi.fn());
    tap.posted({
      frame: bitmap(1920, 1080),
      cropped: false,
      center: { x: 0.25, y: 0.5 },
      side: 600,
    });
    const [, sx, sy, width, height] = drawImage.mock.calls[0];
    expect([sx, sy, width, height]).toEqual([180, 240, 600, 600]);
  });

  it("takes a frame that is already the square whole", () => {
    const { tap, drawImage } = harness();
    tap.subscribe(vi.fn());
    tap.posted({
      frame: bitmap(1080, 1080),
      cropped: true,
      center: { x: 0.25, y: 0.5 },
    });
    const [, sx, sy, width, height] = drawImage.mock.calls[0];
    expect([sx, sy, width, height]).toEqual([0, 0, 1080, 1080]);
  });

  it("does not answer a new watcher with a copy taken for one who left", () => {
    const { tap } = harness();
    const unsubscribe = tap.subscribe(vi.fn());
    tap.posted({ frame: bitmap(512, 512), cropped: true });
    unsubscribe();
    const listener = vi.fn();
    tap.subscribe(listener);
    tap.answered();
    expect(listener).not.toHaveBeenCalled();
  });
});
