import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ScanIntervalIndicator } from "@/components/ScanIntervalIndicator";
import { INITIAL_DEBUG } from "@/context/DetectionContext";
import type { DebugSnapshot } from "@/context/DetectionContext";

const snapshot = (scanIntervalMs: number): DebugSnapshot => ({
  ...INITIAL_DEBUG,
  // A round trip that differs, so a pill reading the wrong field shows.
  roundTripMs: 77,
  scanIntervalMs,
});

describe("ScanIntervalIndicator", () => {
  it("shows a placeholder until two scans have landed", () => {
    render(<ScanIntervalIndicator getDebug={() => snapshot(0)} />);
    expect(screen.getByText(/--/)).toBeInTheDocument();
  });

  it("follows the interval, not the round trip, as scans land", async () => {
    let current = snapshot(1_000.4);
    render(<ScanIntervalIndicator getDebug={() => current} />);
    await waitFor(() => expect(screen.getByText(/1000/)).toBeInTheDocument());
    current = snapshot(2_350);
    await waitFor(() => expect(screen.getByText(/2350/)).toBeInTheDocument());
  });
});
