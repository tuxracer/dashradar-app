import { describe, expect, it } from "vitest";
import { pairingUrl, parsePairingUrl } from ".";

const pairing = { room: "0123456789abcdef", secret: "fedcba9876543210" };

const at = (path: string) => new URL(path, "https://example.test");

describe("parsePairingUrl", () => {
  it("reads back the pairing a host's link was built from", () => {
    const link = new URL(pairingUrl("https://example.test", pairing));
    expect(parsePairingUrl(link)).toEqual(pairing);
  });

  it("keeps the secret out of everything a server is sent", () => {
    const link = new URL(pairingUrl("https://example.test", pairing));
    expect(link.pathname + link.search).not.toContain(pairing.secret);
    expect(link.pathname + link.search).not.toContain(pairing.room);
  });

  it("refuses a URL that is not a pairing link", () => {
    expect(parsePairingUrl(at("/"))).toBeUndefined();
    expect(parsePairingUrl(at("/host"))).toBeUndefined();
    expect(
      parsePairingUrl(at(`/#${pairing.room}.${pairing.secret}`)),
    ).toBeUndefined();
  });

  it("refuses a link with a missing, extra, or malformed part", () => {
    expect(parsePairingUrl(at("/pair"))).toBeUndefined();
    expect(parsePairingUrl(at(`/pair#${pairing.room}`))).toBeUndefined();
    expect(
      parsePairingUrl(at(`/pair#${pairing.room}.${pairing.secret}.extra`)),
    ).toBeUndefined();
    expect(
      parsePairingUrl(at(`/pair#${pairing.room}.not-hex`)),
    ).toBeUndefined();
    expect(parsePairingUrl(at(`/pair#${pairing.room}.abc`))).toBeUndefined();
  });
});
