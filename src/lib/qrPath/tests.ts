import { describe, expect, it } from "vitest";
import { QR_QUIET_ZONE, qrPath } from ".";

/** Every stroke of a path as its row and the columns it covers. */
const strokes = (path: string) =>
  [...path.matchAll(/M(\d+) ([\d.]+)h(\d+)/g)].map(([, x, y, length]) => ({
    start: Number(x),
    end: Number(x) + Number(length),
    row: Number(y),
  }));

describe("qrPath", () => {
  it("keeps every module inside the quiet zone", () => {
    const { path, size } = qrPath("https://example.test/#pair=abc.def");
    const drawn = strokes(path);
    expect(drawn.length).toBeGreaterThan(0);
    for (const { start, end, row } of drawn) {
      expect(start).toBeGreaterThanOrEqual(QR_QUIET_ZONE);
      expect(end).toBeLessThanOrEqual(size - QR_QUIET_ZONE);
      expect(row).toBeGreaterThan(QR_QUIET_ZONE);
      expect(row).toBeLessThan(size - QR_QUIET_ZONE);
    }
  });

  it("draws the finder pattern's top edge as one seven-module run", () => {
    const { path } = qrPath("anything");
    expect(strokes(path)[0]).toEqual({
      start: QR_QUIET_ZONE,
      end: QR_QUIET_ZONE + 7,
      row: QR_QUIET_ZONE + 0.5,
    });
  });
});
