import { describe, expect, it } from "vitest";
import { browserName, deviceKind } from "./index";

const UA = {
  chromeAndroid:
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36",
  safariIphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  chromeIphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1",
  edgeWindows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
  samsungAndroid:
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36",
  firefoxAndroid:
    "Mozilla/5.0 (Android 16; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0",
  safariMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  chromeLinux:
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
};

describe("browserName", () => {
  it.each([
    [UA.chromeAndroid, "Chrome"],
    [UA.safariIphone, "Safari"],
    [UA.firefoxAndroid, "Firefox"],
    // Both of these also say Chrome and Safari, which must not win.
    [UA.edgeWindows, "Edge"],
    [UA.samsungAndroid, "Samsung Internet"],
  ])("names the browser behind %s", (userAgent, name) => {
    expect(browserName(userAgent)).toBe(name);
  });

  it("marks another brand on iOS as WebKit underneath", () => {
    expect(browserName(UA.chromeIphone)).toBe("Chrome (WebKit)");
  });

  it("leaves the version out", () => {
    expect(browserName(UA.chromeAndroid)).not.toMatch(/\d/);
  });

  it("admits when it does not recognize the browser", () => {
    expect(browserName("SomethingElse/1.0")).toBe("unknown");
  });
});

describe("deviceKind", () => {
  it.each([
    [UA.chromeAndroid, "Android"],
    [UA.safariIphone, "iPhone"],
    [UA.edgeWindows, "Windows"],
    [UA.chromeLinux, "Linux"],
    [UA.safariMac, "Mac"],
  ])("names the platform behind %s", (userAgent, kind) => {
    expect(deviceKind(userAgent, 0)).toBe(kind);
  });

  it("tells an iPad claiming to be a Mac apart by its touchscreen", () => {
    expect(deviceKind(UA.safariMac, 5)).toBe("iPad");
  });

  it("does not call an Android phone Linux", () => {
    // The Android user agent contains both words.
    expect(deviceKind(UA.chromeAndroid, 5)).toBe("Android");
  });
});
