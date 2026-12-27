import type { Mock } from "vitest";
import { describe, expect, it, vi } from "vitest";
import type { ModelFrameListener } from ".";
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

const post = (
  overrides: Partial<
    Parameters<ReturnType<typeof harness>["tap"]["posted"]>[0]
  > = {},
) => ({
  frame: bitmap(512, 512),
  cropped: true,
  view: { kind: "sweep" },
  expectedMs: 400,
  ...overrides,
});

const types = (listener: Mock<ModelFrameListener>) =>
  listener.mock.calls.map(([event]) => event.type);

describe("createModelFrameTap", () => {
  it("copies nothing while nobody is watching", () => {
    const { tap, drawImage } = harness();
    tap.posted(post({ frame: bitmap(1920, 1080), cropped: false }));
    tap.answered();
    expect(drawImage).not.toHaveBeenCalled();
  });

  it("hands the picture on as it is posted, then says how the scan ended", () => {
    const { tap, picture } = harness();
    const listener = vi.fn<ModelFrameListener>();
    tap.subscribe(listener);
    tap.posted(post());
    expect(listener).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: "posted", picture, expectedMs: 400 }),
    );
    tap.answered();
    tap.posted(post());
    tap.skipped();
    expect(types(listener)).toEqual([
      "posted",
      "answered",
      "posted",
      "skipped",
    ]);
  });

  it("says nothing for an ending with no frame behind it", () => {
    const { tap } = harness();
    const listener = vi.fn<ModelFrameListener>();
    tap.subscribe(listener);
    tap.answered();
    tap.skipped();
    tap.posted(post());
    tap.answered();
    tap.answered();
    expect(types(listener)).toEqual(["posted", "answered"]);
  });

  it("cuts the scanned square out of a whole frame", () => {
    const { tap, drawImage } = harness();
    tap.subscribe(vi.fn());
    tap.posted(
      post({
        frame: bitmap(1920, 1080),
        cropped: false,
        view: { kind: "look", center: { x: 0.25, y: 0.5 }, side: 600 },
      }),
    );
    const [, sx, sy, width, height] = drawImage.mock.calls[0];
    expect([sx, sy, width, height]).toEqual([180, 240, 600, 600]);
  });

  it("takes a frame that is already the square whole", () => {
    const { tap, drawImage } = harness();
    tap.subscribe(vi.fn());
    tap.posted(
      post({
        frame: bitmap(1080, 1080),
        view: { kind: "sweep", center: { x: 0.25, y: 0.5 } },
      }),
    );
    const [, sx, sy, width, height] = drawImage.mock.calls[0];
    expect([sx, sy, width, height]).toEqual([0, 0, 1080, 1080]);
  });

  it("does not tell a new watcher how a scan it never saw ended", () => {
    const { tap } = harness();
    const unsubscribe = tap.subscribe(vi.fn());
    tap.posted(post());
    unsubscribe();
    const listener = vi.fn<ModelFrameListener>();
    tap.subscribe(listener);
    tap.answered();
    expect(listener).not.toHaveBeenCalled();
  });
});
