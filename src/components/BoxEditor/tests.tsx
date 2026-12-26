import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  boxAt,
  boxBetween,
  BoxEditor,
  EDITOR_MAX_ZOOM,
  holdOn,
  moveView,
  slideBox,
} from "@/components/BoxEditor";
import type { NormalizedBox } from "@/types";

describe("boxBetween", () => {
  it("spans the drag whichever corner it started from", () => {
    const box = { xmin: 0.2, ymin: 0.3, xmax: 0.6, ymax: 0.8 };
    expect(boxBetween({ x: 0.6, y: 0.3 }, { x: 0.2, y: 0.8 })).toEqual(box);
    expect(boxBetween({ x: 0.2, y: 0.8 }, { x: 0.6, y: 0.3 })).toEqual(box);
  });

  it("stops at the picture's edge for a drag that runs off it", () => {
    expect(boxBetween({ x: 0.9, y: 0.5 }, { x: 1.4, y: -0.2 })).toEqual({
      xmin: 0.9,
      ymin: 0,
      xmax: 1,
      ymax: 0.5,
    });
  });
});

describe("boxAt", () => {
  const outer = { xmin: 0, ymin: 0, xmax: 1, ymax: 1 };
  const inner = { xmin: 0.4, ymin: 0.4, xmax: 0.6, ymax: 0.6 };

  it("picks the smaller of two boxes holding the point, in either order", () => {
    expect(boxAt([outer, inner], { x: 0.5, y: 0.5 })).toBe(1);
    expect(boxAt([inner, outer], { x: 0.5, y: 0.5 })).toBe(0);
    expect(boxAt([inner, outer], { x: 0.1, y: 0.1 })).toBe(1);
  });

  it("finds nothing where no box is", () => {
    expect(boxAt([inner], { x: 0.1, y: 0.1 })).toBeUndefined();
    expect(boxAt([], { x: 0.5, y: 0.5 })).toBeUndefined();
  });
});

describe("holdOn", () => {
  const size = { width: 1000, height: 1000 };
  const box = { xmin: 0.2, ymin: 0.2, xmax: 0.6, ymax: 0.6 };

  it("takes the nearest corner, anchored on the opposite one", () => {
    expect(holdOn(box, { x: 0.61, y: 0.59 }, size)).toEqual({
      kind: "resize",
      anchor: { x: 0.2, y: 0.2 },
      offset: { x: expect.closeTo(-0.01), y: expect.closeTo(0.01) },
    });
  });

  it("moves the box from its middle and holds nothing away from it", () => {
    expect(holdOn(box, { x: 0.4, y: 0.4 }, size)).toEqual({ kind: "move" });
    expect(holdOn(box, { x: 0.8, y: 0.4 }, size)).toBeUndefined();
  });

  it("leaves a middle to move a box smaller than a fingertip by", () => {
    const small = { xmin: 0.5, ymin: 0.5, xmax: 0.52, ymax: 0.52 };
    expect(holdOn(small, { x: 0.51, y: 0.51 }, size)).toEqual({ kind: "move" });
    // Just outside it, a corner is still a fingertip's reach away.
    expect(holdOn(small, { x: 0.53, y: 0.53 }, size)?.kind).toBe("resize");
  });
});

describe("slideBox", () => {
  it("stops whole at the picture's edge, keeping its size", () => {
    const slid = slideBox(
      { xmin: 0.6, ymin: 0.1, xmax: 0.9, ymax: 0.3 },
      { x: 0.5, y: -0.5 },
    );
    expect(slid.xmin).toBeCloseTo(0.7);
    expect(slid.xmax).toBeCloseTo(1);
    expect(slid.ymin).toBeCloseTo(0);
    expect(slid.ymax).toBeCloseTo(0.2);
  });
});

describe("moveView", () => {
  const stage = { width: 400, height: 300 };
  const start = { scale: 1, x: 0, y: 0 };
  /** Where a point of the unzoomed stage is drawn under a view. */
  const drawnAt = (
    view: { scale: number; x: number; y: number },
    point: { x: number; y: number },
  ) => ({
    x: point.x * view.scale + view.x,
    y: point.y * view.scale + view.y,
  });

  it("keeps what is under the fingers under them while zooming", () => {
    const anchor = { x: 300, y: 100 };
    const zoomed = moveView(start, anchor, anchor, 3, stage);
    expect(drawnAt(zoomed, anchor)).toEqual(anchor);
    // And again from there, about a point that is no longer where it began.
    const further = moveView(zoomed, anchor, { x: 280, y: 120 }, 4, stage);
    expect(drawnAt(further, anchor)).toEqual({ x: 280, y: 120 });
  });

  it("never pans far enough to show past the stage", () => {
    const dragged = moveView(
      { scale: 2, x: -100, y: -100 },
      { x: 0, y: 0 },
      { x: 900, y: -900 },
      2,
      stage,
    );
    expect(dragged).toEqual({ scale: 2, x: 0, y: -300 });
  });

  it("stops at no zoom and at the most allowed", () => {
    const anchor = { x: 200, y: 150 };
    expect(moveView(start, anchor, anchor, 0.2, stage)).toEqual(start);
    expect(moveView(start, anchor, anchor, 100, stage).scale).toBe(
      EDITOR_MAX_ZOOM,
    );
  });
});

describe("BoxEditor", () => {
  const reference: NormalizedBox[] = [
    { xmin: 0.7, ymin: 0.7, xmax: 0.9, ymax: 0.9 },
  ];

  /** Renders the editor over a 200px picture at the screen's origin. */
  const renderEditor = () => {
    const onSave = vi.fn();
    render(
      <BoxEditor
        src="blob:picture"
        reference={reference}
        hint="Draw"
        saving={false}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );
    const stage = screen.getByTestId("box-editor-stage");
    const rect = { left: 0, top: 0, width: 200, height: 200 } as DOMRect;
    stage.getBoundingClientRect = () => rect;
    const sheet = stage.querySelector("img")?.parentElement;
    if (!sheet) {
      throw new Error("no picture");
    }
    sheet.getBoundingClientRect = () => rect;
    const drag = (
      from: [number, number],
      to: [number, number],
      pointerId = 1,
    ) => {
      fireEvent.pointerDown(stage, {
        pointerId,
        clientX: from[0],
        clientY: from[1],
      });
      fireEvent.pointerMove(stage, {
        pointerId,
        clientX: to[0],
        clientY: to[1],
      });
      fireEvent.pointerUp(stage, { pointerId, clientX: to[0], clientY: to[1] });
    };
    const save = () => {
      fireEvent.click(screen.getByTestId("box-editor-save"));
      return onSave.mock.calls.at(-1)?.[0] as NormalizedBox[];
    };
    return { stage, drag, save, onSave };
  };

  it("saves a dragged box as fractions of the picture, and not the reference ones", () => {
    const { drag, save } = renderEditor();
    expect(screen.getByTestId("box-editor-save")).toBeDisabled();
    drag([20, 40], [100, 120]);
    expect(save()).toEqual([{ xmin: 0.1, ymin: 0.2, xmax: 0.5, ymax: 0.6 }]);
  });

  it("takes a reference box on a tap, and deletes the selected one", () => {
    const { drag, save } = renderEditor();
    drag([160, 160], [161, 160]);
    expect(save()).toEqual(reference);
    fireEvent.click(screen.getByTestId("box-editor-delete"));
    expect(screen.getByTestId("box-editor-save")).toBeDisabled();
  });

  const closeTo = (box: NormalizedBox) => ({
    xmin: expect.closeTo(box.xmin),
    ymin: expect.closeTo(box.ymin),
    xmax: expect.closeTo(box.xmax),
    ymax: expect.closeTo(box.ymax),
  });

  it("moves the box just drawn by its middle and resizes it by a corner", () => {
    const { drag, save } = renderEditor();
    drag([20, 40], [100, 120]);
    drag([60, 80], [80, 90]);
    expect(save()).toEqual([
      closeTo({ xmin: 0.2, ymin: 0.25, xmax: 0.6, ymax: 0.65 }),
    ]);
    // The bottom right corner, taken a little off its exact place.
    drag([122, 132], [142, 142]);
    expect(save()).toEqual([
      closeTo({ xmin: 0.2, ymin: 0.25, xmax: 0.7, ymax: 0.7 }),
    ]);
  });

  it("draws a second box inside one that is not selected", () => {
    const { drag, save } = renderEditor();
    drag([20, 20], [180, 180]);
    // A tap on the selected box lets go of it.
    drag([100, 100], [100, 100]);
    expect(screen.queryAllByTestId("box-editor-handle")).toHaveLength(0);
    drag([60, 60], [120, 120]);
    expect(save()).toHaveLength(2);
  });

  it("puts a box back when a second finger turns moving it into a pinch", () => {
    const { stage, drag, save } = renderEditor();
    drag([20, 40], [100, 120]);
    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 60, clientY: 80 });
    fireEvent.pointerMove(stage, { pointerId: 1, clientX: 90, clientY: 80 });
    fireEvent.pointerDown(stage, { pointerId: 2, clientX: 150, clientY: 150 });
    fireEvent.pointerUp(stage, { pointerId: 2, clientX: 150, clientY: 150 });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 90, clientY: 80 });
    expect(save()).toEqual([{ xmin: 0.1, ymin: 0.2, xmax: 0.5, ymax: 0.6 }]);
  });

  it("draws nothing when a second finger turns the drag into a pinch", () => {
    const { stage, save, drag } = renderEditor();
    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 20, clientY: 20 });
    fireEvent.pointerDown(stage, { pointerId: 2, clientX: 120, clientY: 120 });
    fireEvent.pointerMove(stage, { pointerId: 2, clientX: 180, clientY: 180 });
    fireEvent.pointerUp(stage, { pointerId: 2, clientX: 180, clientY: 180 });
    // The finger left down ends the gesture without leaving a box behind.
    fireEvent.pointerMove(stage, { pointerId: 1, clientX: 90, clientY: 90 });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 90, clientY: 90 });
    expect(screen.getByTestId("box-editor-save")).toBeDisabled();
    drag([20, 40], [100, 120]);
    expect(save()).toHaveLength(1);
  });
});
