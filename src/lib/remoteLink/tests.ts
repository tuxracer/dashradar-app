import { describe, expect, it } from "vitest";
import { summarizeCandidates } from ".";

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
