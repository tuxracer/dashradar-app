import { afterEach, describe, expect, it } from "vitest";
import { readKept, REVIEW_KEPT_KEY_PREFIX, writeKept } from "@/lib/reviewKept";

afterEach(() => {
  window.localStorage.clear();
});

describe("reviewKept", () => {
  it("reads back what was kept, per project", () => {
    writeKept("ws/a", new Set(["one", "two"]));
    writeKept("ws/b", new Set(["three"]));
    expect([...readKept("ws/a")]).toEqual(["one", "two"]);
    expect([...readKept("ws/b")]).toEqual(["three"]);
    expect(readKept("ws/c").size).toBe(0);
  });

  it("treats a list it cannot read as empty, and drops what is not an id", () => {
    window.localStorage.setItem(REVIEW_KEPT_KEY_PREFIX + "ws/a", "{nope");
    expect(readKept("ws/a").size).toBe(0);
    window.localStorage.setItem(
      REVIEW_KEPT_KEY_PREFIX + "ws/a",
      JSON.stringify(["ok", 7, null]),
    );
    expect([...readKept("ws/a")]).toEqual(["ok"]);
  });
});
