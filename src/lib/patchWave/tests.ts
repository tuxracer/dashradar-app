import { describe, expect, it } from "vitest";
import { PATCH_WAVE_GRID, patchWaveTile } from ".";

const last = PATCH_WAVE_GRID - 1;

describe("patchWaveTile", () => {
  it("leaves every tile unread before the wave starts", () => {
    expect(patchWaveTile(0, 0, 0)).toBe(0);
    expect(patchWaveTile(0, last, last)).toBe(0);
  });

  it("has left every tile when the run is over", () => {
    expect(patchWaveTile(1, 0, 0)).toBe(1);
    expect(patchWaveTile(1, last, last)).toBe(1);
  });

  it("reaches the near corner before the far one", () => {
    expect(patchWaveTile(0.3, 0, 0)).toBe(1);
    expect(patchWaveTile(0.3, last, last)).toBe(0);
  });

  it("flashes the tiles of one diagonal together", () => {
    const mid = patchWaveTile(0.45, 3, 12);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    expect(patchWaveTile(0.45, 12, 3)).toBe(mid);
  });

  it("stays in range for a run that overshoots", () => {
    expect(patchWaveTile(4, 2, 2)).toBe(1);
    expect(patchWaveTile(-1, 2, 2)).toBe(0);
  });
});
