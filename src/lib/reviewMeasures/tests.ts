import { afterEach, describe, expect, it } from "vitest";
import {
  readMeasures,
  REVIEW_MEASURES_KEY_PREFIX,
  writeMeasures,
} from "@/lib/reviewMeasures";

const boxes = {
  width: 100,
  height: 50,
  boxes: [{ label: "police", xmin: 1, ymin: 2, xmax: 3, ymax: 4 }],
};

afterEach(() => {
  window.localStorage.clear();
});

describe("reviewMeasures", () => {
  it("reads back what was measured, per project", () => {
    writeMeasures("ws/a", new Map([["one", boxes]]));
    expect(readMeasures("ws/a").get("one")).toEqual(boxes);
    expect(readMeasures("ws/b").size).toBe(0);
  });

  it("treats a store it cannot read as empty, and drops what is not a set of boxes", () => {
    const key = REVIEW_MEASURES_KEY_PREFIX + "ws/a";
    window.localStorage.setItem(key, "{nope");
    expect(readMeasures("ws/a").size).toBe(0);
    window.localStorage.setItem(
      key,
      JSON.stringify({
        good: boxes,
        sizeless: { boxes: [] },
        badBox: { width: 1, height: 1, boxes: [{ label: "x" }] },
      }),
    );
    expect([...readMeasures("ws/a").keys()]).toEqual(["good"]);
  });
});
