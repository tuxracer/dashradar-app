import { describe, expect, it } from "vitest";
import {
  candidateAddresses,
  connectionPathFrom,
  joinFrame,
  privateAddress,
  remoteLinkStatus,
  splitFrame,
  summarizeCandidates,
} from ".";
import type { RemoteLinkFacts } from ".";

describe("summarizeCandidates", () => {
  it("counts each kind, and tells a hidden host address from a real one", () => {
    expect(
      summarizeCandidates([
        "candidate:1 1 udp 2122260223 192.168.1.20 54321 typ host generation 0",
        "candidate:2 1 udp 2122194687 3f1c9a2e-77aa.local 54322 typ host generation 0",
        "candidate:3 1 udp 1686052607 203.0.113.9 54323 typ srflx raddr 0.0.0.0 rport 0",
        "candidate:4 1 udp 2122260223 192.168.1.21 54324 typ host",
      ]),
    ).toBe("host×2 mdns×1 srflx×1");
  });

  it("reports none for no candidates or lines that are not candidates", () => {
    expect(summarizeCandidates([])).toBe("none");
    expect(summarizeCandidates(["", "end-of-candidates"])).toBe("none");
  });
});

describe("remoteLinkStatus", () => {
  const facts = (
    overrides: Partial<RemoteLinkFacts> = {},
  ): RemoteLinkFacts => ({
    joined: true,
    hostReady: false,
    hostState: undefined,
    peers: 0,
    roomError: undefined,
    iceState: undefined,
    ...overrides,
  });

  it("is searching until something in the room answers", () => {
    expect(remoteLinkStatus(facts()).step).toBe("searching");
    expect(remoteLinkStatus(facts({ joined: false })).step).toBe("off");
  });

  it("is connecting while an attempt is under way", () => {
    expect(remoteLinkStatus(facts({ iceState: "checking" })).step).toBe(
      "connecting",
    );
    expect(remoteLinkStatus(facts({ peers: 1 })).step).toBe("connecting");
  });

  it("names why an attempt failed", () => {
    expect(
      remoteLinkStatus(
        facts({ roomError: "peer-connect-failed", iceState: "failed" }),
      ),
    ).toEqual({ step: "failed", failure: "connect" });
    expect(remoteLinkStatus(facts({ roomError: "relay-failed" }))).toEqual({
      step: "failed",
      failure: "relay",
    });
    expect(remoteLinkStatus(facts({ peers: 1, hostState: "error" }))).toEqual({
      step: "failed",
      failure: "host",
    });
  });

  it("shows a fresh attempt over the failure before it", () => {
    expect(
      remoteLinkStatus(
        facts({ roomError: "peer-connect-failed", iceState: "checking" }),
      ).step,
    ).toBe("connecting");
  });

  it("lets a host that answered outrank an older failure", () => {
    expect(
      remoteLinkStatus(
        facts({
          peers: 1,
          hostState: "loading",
          roomError: "peer-connect-failed",
        }),
      ).step,
    ).toBe("loading");
    expect(
      remoteLinkStatus(
        facts({ peers: 1, hostReady: true, roomError: "peer-connect-failed" }),
      ).step,
    ).toBe("ready");
  });
});

describe("candidateAddresses", () => {
  it("lists each address once with its kind", () => {
    expect(
      candidateAddresses([
        "candidate:1 1 udp 2122260223 192.168.1.20 54321 typ host generation 0",
        "candidate:5 1 tcp 1518280447 192.168.1.20 9 typ host tcptype active",
        "candidate:3 1 udp 1686052607 203.0.113.9 54323 typ srflx raddr 0.0.0.0 rport 0",
        "end-of-candidates",
      ]),
    ).toEqual(["192.168.1.20 host", "203.0.113.9 srflx"]);
  });
});

describe("privateAddress", () => {
  it("picks the address on the local network over public and IPv6 ones", () => {
    expect(
      privateAddress([
        "192.0.0.4 host",
        "2607:fb91:1e1:a00b::1 host",
        "24.253.47.28 srflx",
        "192.168.86.55 host",
      ]),
    ).toBe("192.168.86.55");
    expect(privateAddress(["172.20.10.2 host"])).toBe("172.20.10.2");
  });

  it("finds none among public addresses", () => {
    expect(privateAddress(["172.217.4.1 host", "24.253.47.28 srflx"])).toBe(
      undefined,
    );
  });
});

describe("connectionPathFrom", () => {
  const stats = (
    local: Record<string, unknown>,
    remote: Record<string, unknown>,
    pair: Record<string, unknown> = {},
  ) => [
    { id: "T", type: "transport", selectedCandidatePairId: "P" },
    // A pair that was tried and not chosen must not be read.
    {
      id: "X",
      type: "candidate-pair",
      localCandidateId: "L",
      remoteCandidateId: "R2",
      currentRoundTripTime: 9,
    },
    {
      id: "P",
      type: "candidate-pair",
      localCandidateId: "L",
      remoteCandidateId: "R",
      ...pair,
    },
    { id: "L", type: "local-candidate", protocol: "udp", ...local },
    { id: "R", type: "remote-candidate", ...remote },
    { id: "R2", type: "remote-candidate", candidateType: "relay" },
  ];

  it("reads the selected pair, with its round trip in milliseconds", () => {
    expect(
      connectionPathFrom(
        stats(
          { candidateType: "srflx", networkType: "cellular" },
          { candidateType: "srflx", address: "203.0.113.9" },
          { currentRoundTripTime: 0.062 },
        ),
      ),
    ).toEqual({
      route: "internet",
      ours: "srflx",
      theirs: "srflx",
      protocol: "udp",
      network: "cellular",
      roundTripMs: 62,
    });
  });

  it("calls two own addresses, or a private far address, the same network", () => {
    expect(
      connectionPathFrom(
        stats({ candidateType: "host" }, { candidateType: "host" }),
      )?.route,
    ).toBe("local");
    expect(
      connectionPathFrom(
        stats(
          { candidateType: "host" },
          { candidateType: "prflx", address: "192.168.1.20" },
        ),
      )?.route,
    ).toBe("local");
  });

  it("calls a relay at either end relayed", () => {
    expect(
      connectionPathFrom(
        stats({ candidateType: "relay" }, { candidateType: "host" }),
      )?.route,
    ).toBe("relay");
  });

  it("falls back to a pair marked selected, and reports nothing without one", () => {
    const [, , pair, local, remote] = stats(
      { candidateType: "host", networkType: "unknown" },
      { candidateType: "host" },
      { selected: true },
    );
    expect(connectionPathFrom([pair, local, remote])?.route).toBe("local");
    expect(connectionPathFrom([pair, local, remote])?.network).toBeUndefined();
    expect(connectionPathFrom([local, remote])).toBeUndefined();
    expect(connectionPathFrom([])).toBeUndefined();
  });
});

describe("splitFrame", () => {
  const bytes = (length: number) =>
    Uint8Array.from({ length }, (_, index) => index % 251);

  it("cuts a frame into pieces no larger than asked, that join back to it", () => {
    const frame = bytes(1_000);
    const pieces = splitFrame(frame, 300);
    expect(pieces.map((piece) => piece.byteLength)).toEqual([
      300, 300, 300, 100,
    ]);
    expect(joinFrame(pieces)).toEqual(frame);
  });

  it("leaves no empty last piece when the frame divides evenly", () => {
    expect(splitFrame(bytes(600), 300)).toHaveLength(2);
  });

  it("gives a frame that fits, or an empty one, back as one piece", () => {
    const frame = bytes(200);
    expect(splitFrame(frame, 300)).toEqual([frame]);
    expect(splitFrame(bytes(0), 300)).toHaveLength(1);
  });
});
