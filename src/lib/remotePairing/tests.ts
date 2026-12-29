import { describe, expect, it } from "vitest";
import { pairingUrl, parsePairingHash } from ".";

const pairing = { room: "0123456789abcdef", secret: "fedcba9876543210" };

describe("parsePairingHash", () => {
  it("reads back the pairing a host's link was built from", () => {
    const { hash } = new URL(pairingUrl("https://example.test", pairing));
    expect(parsePairingHash(hash)).toEqual(pairing);
  });

  it("refuses a fragment that is not a pairing link", () => {
    expect(parsePairingHash("")).toBeUndefined();
    expect(parsePairingHash("#host")).toBeUndefined();
  });

  it("refuses a link with a missing, extra, or malformed part", () => {
    expect(parsePairingHash(`#pair=${pairing.room}`)).toBeUndefined();
    expect(
      parsePairingHash(`#pair=${pairing.room}.${pairing.secret}.extra`),
    ).toBeUndefined();
    expect(parsePairingHash(`#pair=${pairing.room}.not-hex`)).toBeUndefined();
    expect(parsePairingHash(`#pair=${pairing.room}.abc`)).toBeUndefined();
  });
});
