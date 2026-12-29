import { describe, expect, it } from "vitest";
import { pairingUrl, parsePairingPath } from ".";

const pairing = { room: "0123456789abcdef", secret: "fedcba9876543210" };

describe("parsePairingPath", () => {
  it("reads back the pairing a host's link was built from", () => {
    const { pathname } = new URL(pairingUrl("https://example.test", pairing));
    expect(parsePairingPath(pathname)).toEqual(pairing);
  });

  it("refuses a path that is not a pairing link", () => {
    expect(parsePairingPath("/")).toBeUndefined();
    expect(parsePairingPath("/host")).toBeUndefined();
  });

  it("refuses a link with a missing, extra, or malformed part", () => {
    expect(parsePairingPath(`/pair/${pairing.room}`)).toBeUndefined();
    expect(
      parsePairingPath(`/pair/${pairing.room}.${pairing.secret}.extra`),
    ).toBeUndefined();
    expect(parsePairingPath(`/pair/${pairing.room}.not-hex`)).toBeUndefined();
    expect(parsePairingPath(`/pair/${pairing.room}.abc`)).toBeUndefined();
  });
});
