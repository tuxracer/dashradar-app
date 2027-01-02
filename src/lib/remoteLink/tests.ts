import { describe, expect, it, vi } from "vitest";
import {
  candidateAddresses,
  connectionPathFrom,
  answerAgeMs,
  createResultInbox,
  frameAgeFrom,
  joinFrame,
  privateAddress,
  remoteLinkStatus,
  splitFrame,
  videoStatsFrom,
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

describe("createResultInbox", () => {
  const setup = () => {
    let clock = 0;
    const inbox = createResultInbox<string>({
      maxAgeMs: 400,
      timeoutMs: 1_500,
      now: () => clock,
    });
    return {
      inbox,
      advance: (ms: number) => {
        clock += ms;
      },
    };
  };

  it("hands a result to the scan already waiting for its square", async () => {
    const { inbox } = setup();
    const taken = inbox.take("left");
    inbox.offer("right", "other square");
    inbox.offer("left", "first");
    await expect(taken).resolves.toBe("first");
  });

  it("hands a held result out once, then waits for the next", async () => {
    const { inbox } = setup();
    inbox.offer("left", "first");
    await expect(inbox.take("left")).resolves.toBe("first");
    const next = inbox.take("left");
    inbox.offer("left", "second");
    await expect(next).resolves.toBe("second");
  });

  it("keeps only the newest result for a square nobody has asked about", async () => {
    const { inbox } = setup();
    inbox.offer("left", "older");
    inbox.offer("left", "newer");
    await expect(inbox.take("left")).resolves.toBe("newer");
  });

  it("drops a result that sat too long and waits for a fresh one", async () => {
    const { inbox, advance } = setup();
    inbox.offer("left", "stale");
    advance(401);
    const taken = inbox.take("left");
    inbox.offer("left", "fresh");
    await expect(taken).resolves.toBe("fresh");
  });

  it("fails a scan the host never answers, and every scan on clear", async () => {
    vi.useFakeTimers();
    try {
      const { inbox } = setup();
      const unanswered = inbox.take("left");
      const failed = expect(unanswered).rejects.toMatchObject({
        code: "NO_VIDEO",
      });
      await vi.advanceTimersByTimeAsync(1_500);
      await failed;

      const cleared = inbox.take("right");
      const dropped = expect(cleared).rejects.toMatchObject({
        code: "NO_VIDEO",
      });
      inbox.clear();
      await dropped;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("videoStatsFrom", () => {
  const sent = (bytesSent: number, extra: Record<string, unknown> = {}) => [
    { type: "outbound-rtp", kind: "audio", bytesSent: 1 },
    {
      type: "outbound-rtp",
      kind: "video",
      frameWidth: 960,
      frameHeight: 540,
      framesPerSecond: 15,
      bytesSent,
      ...extra,
    },
  ];

  it("reads the video entry's size and frame rate, with no bitrate from one sample", () => {
    expect(videoStatsFrom(sent(1_000), "outbound-rtp", undefined, 0)).toEqual({
      bytes: 1_000,
      stats: {
        width: 960,
        height: 540,
        framesPerSecond: 15,
        megabitsPerSecond: undefined,
        limitedBy: undefined,
      },
    });
  });

  it("measures the bitrate between two samples", () => {
    const read = videoStatsFrom(
      sent(350_000),
      "outbound-rtp",
      { bytes: 100_000, at: 1_000 },
      2_000,
    );
    // 250,000 bytes in one second.
    expect(read?.stats.megabitsPerSecond).toBe(2);
  });

  it("names what is holding the encoder back, and nothing when nothing is", () => {
    expect(
      videoStatsFrom(
        sent(1, { qualityLimitationReason: "bandwidth" }),
        "outbound-rtp",
        undefined,
        0,
      )?.stats.limitedBy,
    ).toBe("bandwidth");
    expect(
      videoStatsFrom(
        sent(1, { qualityLimitationReason: "none" }),
        "outbound-rtp",
        undefined,
        0,
      )?.stats.limitedBy,
    ).toBeUndefined();
  });

  it("reports nothing while no video is flowing", () => {
    expect(videoStatsFrom([], "outbound-rtp", undefined, 0)).toBeUndefined();
    expect(
      videoStatsFrom(sent(1), "inbound-rtp", undefined, 0),
    ).toBeUndefined();
  });
});

describe("frameAgeFrom", () => {
  it("counts from the capture when the browser reports a believable one", () => {
    expect(frameAgeFrom({ captureTime: 900, receiveTime: 960 }, 1_000)).toEqual(
      { frameAgeMs: 100, frameAgeFrom: "capture" },
    );
  });

  it("falls back to the arrival when the capture is missing or absurd", () => {
    const arrival = { frameAgeMs: 40, frameAgeFrom: "arrival" };
    expect(frameAgeFrom({ receiveTime: 960 }, 1_000)).toEqual(arrival);
    // Ahead of the clock, and a minute behind it.
    expect(
      frameAgeFrom({ captureTime: 1_200, receiveTime: 960 }, 1_000),
    ).toEqual(arrival);
    expect(
      frameAgeFrom({ captureTime: -60_000, receiveTime: 960 }, 1_000),
    ).toEqual(arrival);
  });

  it("reports nothing without a frame to go on", () => {
    expect(frameAgeFrom(undefined, 1_000)).toEqual({});
    expect(frameAgeFrom({}, 1_000)).toEqual({});
  });
});

describe("answerAgeMs", () => {
  const host = { decodeMs: 1, totalMs: 30 };

  it("adds the trip back and the wait on the phone to a captured frame's age", () => {
    expect(
      answerAgeMs({
        host: { ...host, frameAgeMs: 150, frameAgeFrom: "capture" },
        heldMs: 20,
        roundTripMs: 60,
      }),
    ).toBe(200);
  });

  it("adds the trip out as well when the age starts at the frame's arrival", () => {
    expect(
      answerAgeMs({
        host: { ...host, frameAgeMs: 50, frameAgeFrom: "arrival" },
        heldMs: 20,
        roundTripMs: 60,
      }),
    ).toBe(130);
  });

  it("is unknown without the frame's age or the round trip", () => {
    expect(answerAgeMs({ host, roundTripMs: 60 })).toBeUndefined();
    expect(
      answerAgeMs({
        host: { ...host, frameAgeMs: 50, frameAgeFrom: "capture" },
        roundTripMs: undefined,
      }),
    ).toBeUndefined();
  });
});
