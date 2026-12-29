import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DebugOverlay } from "@/components/DebugOverlay";
import {
  SETTINGS_VERSION,
  SettingsProvider,
  STORAGE_KEY,
} from "@/context/SettingsContext";
import type { DebugSnapshot } from "@/context/DetectionContext";
import { DEFAULT_MODEL } from "@/lib/detectionModels";
import type { DetectionClass } from "@/lib/detectionModels";
import type { OperationProfile } from "@/lib/operationProfile";
import {
  CLASS_LABELS_MAX,
  FONT_SIZE_MAX_PX,
  FONT_SIZE_MIN_PX,
  OPERATION_ROWS_MAX,
} from "./consts";

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

const debug: DebugSnapshot = {
  captureMs: 1.2,
  preprocessMs: 3.4,
  inferenceMs: 5.6,
  decodeMs: 7.8,
  roundTripMs: 9.1,
  scanIntervalMs: 0,
  rawCount: 4,
  filteredCount: 2,
  shownCount: 1,
  overheadMs: 2.5,
  captureFailures: 0,
  pacingDelayMs: 600,
  pacingRule: "rest",
  view: "wide",
  remote: false,
  sceneDelta: 0.4,
  scanSkips: 0,
  scansTotal: 0,
  skipsTotal: 0,
};

const renderOverlay = (
  getDebug: () => DebugSnapshot = () => debug,
  operationProfile?: OperationProfile,
  loadedClasses?: readonly DetectionClass[],
) =>
  render(
    <SettingsProvider>
      <DebugOverlay
        backendProbe={undefined}
        operationProfile={operationProfile}
        modelProgress={{ loadedBytes: 0, totalBytes: 0 }}
        model={DEFAULT_MODEL}
        loadedClasses={loadedClasses}
        getDebug={getDebug}
        videoSize={{ width: 1280, height: 720 }}
        viewportSize={{ width: 800, height: 400 }}
      />
    </SettingsProvider>,
  );

/** Turn the overlay on, which needs the developer master switch on too. */
const enableDebugOverlay = () => {
  window.localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      settingsVersion: SETTINGS_VERSION,
      developerOptions: true,
      showDebug: true,
    }),
  );
};

describe("DebugOverlay", () => {
  it("renders nothing when showDebug is off (the default)", () => {
    const { container } = renderOverlay();
    expect(container).toBeEmptyDOMElement();
  });

  // The overlay is off for every real drive, so its readout must cost the
  // session nothing at all while it is hidden.
  it("schedules no readout while showDebug is off", () => {
    const interval = vi.spyOn(window, "setInterval");
    const frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
    renderOverlay();
    expect(interval).not.toHaveBeenCalled();
    expect(frame).not.toHaveBeenCalled();
  });

  it("polls the snapshot on a timer rather than every frame", async () => {
    // Per-frame polling is what this readout does not need: it is paced in
    // wall time and has nothing to say between ticks.
    enableDebugOverlay();
    const frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
    let current = debug;
    renderOverlay(() => current);
    await waitFor(() => expect(screen.getByText("9.1 ms")).toBeInTheDocument());

    current = { ...debug, roundTripMs: 42.3 };
    await waitFor(() =>
      expect(screen.getByText("42.3 ms")).toBeInTheDocument(),
    );
    expect(frame).not.toHaveBeenCalled();
  });

  it("lists the slowest operations with their share and leaves the tail out", () => {
    enableDebugOverlay();
    // One operation carrying three quarters of the time, then a long tail.
    const tail = Array.from({ length: OPERATION_ROWS_MAX }, (_, index) => ({
      op: `Tail${index}`,
      site: "gpu" as const,
      ms: 1,
      count: 1,
    }));
    renderOverlay(() => debug, {
      scans: 5,
      gpuTimed: true,
      operations: [
        { op: "GridSample", site: "gpu", ms: 3 * tail.length, count: 3 },
        ...tail,
      ],
    });
    expect(screen.getByText(/GridSample/).nextSibling).toHaveTextContent("75%");
    expect(screen.getByText(/Tail0/)).toBeInTheDocument();
    expect(
      screen.queryByText(new RegExp(`Tail${tail.length - 1}`)),
    ).not.toBeInTheDocument();
  });

  it("names the loaded classes only while the list is short", () => {
    enableDebugOverlay();
    const classes = (count: number): DetectionClass[] =>
      Array.from({ length: count }, (_, index) => ({
        index: index + 1,
        label: `thing${index + 1}`,
      }));
    const { unmount } = renderOverlay(() => debug, undefined, classes(2));
    expect(screen.getByText("classes").nextSibling).toHaveTextContent(
      "2 · thing1, thing2",
    );
    unmount();

    const many = CLASS_LABELS_MAX + 1;
    renderOverlay(() => debug, undefined, classes(many));
    expect(screen.getByText("classes").nextSibling).toHaveTextContent(
      new RegExp(`^${many}$`),
    );
  });

  it("shrinks its type until the panels fit, and no further than needed", () => {
    enableDebugOverlay();
    // jsdom lays nothing out, so model a box whose content fits at 8px or less.
    const fitsAtPx = 8;
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return parseFloat(this.style.fontSize) > fitsAtPx ? 200 : 100;
      },
    );
    renderOverlay();
    const overlay = screen.getByText("DEBUG").parentElement?.parentElement;
    expect(overlay?.style.fontSize).toBe(`${fitsAtPx}px`);
    expect(fitsAtPx).toBeLessThan(FONT_SIZE_MAX_PX);
    expect(fitsAtPx).toBeGreaterThan(FONT_SIZE_MIN_PX);
  });
});
