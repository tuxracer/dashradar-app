import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CONTACT_THRESHOLD,
  RadarDetectorScreen,
} from "@/components/RadarDetectorScreen";
import { INITIAL_DEBUG } from "@/context/DetectionContext";
import type { Contact } from "@/context/DetectionContext";
import { isAudible } from "@/lib/radarAudio";

/** Spy on the beeper so tests can observe what level the rAF loop feeds it. */
const beeperUpdate = vi.fn<(level: number, nowMs: number) => void>();

vi.mock("@/lib/radarAudio", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/radarAudio")>()),
  createRadarBeeper: () => ({
    update: beeperUpdate,
    dispose: () => {},
  }),
}));

/** The phase the loop last wrote: idle, live, or the tail draining after. */
const phase = () =>
  screen
    .getByTestId("signal-status")
    .closest("[data-phase]")
    ?.getAttribute("data-phase");

const status = () => screen.getByTestId("signal-status").textContent;
const line = () => screen.getByTestId("signal-line").textContent;

describe("RadarDetectorScreen", () => {
  it("steps the idle heartbeat only when the detector answers a frame", () => {
    vi.useFakeTimers();
    try {
      let debug = { ...INITIAL_DEBUG };
      render(
        <RadarDetectorScreen
          confidence={0}
          audioEnabled={false}
          getDebug={() => debug}
        />,
      );
      const beat = () =>
        screen
          .getByTestId("signal-status")
          .closest("[data-phase]")
          ?.getAttribute("data-beat");
      const resting = beat();

      // A detector that answers nothing leaves the heartbeat where it was.
      vi.advanceTimersByTime(5_000);
      expect(beat()).toBe(resting);

      // A skipped frame is an answer: a still scene must not read as frozen.
      debug = { ...debug, skipsTotal: debug.skipsTotal + 1 };
      vi.advanceTimersByTime(1_000);
      const afterSkip = beat();
      expect(afterSkip).not.toBe(resting);

      debug = { ...debug, scansTotal: debug.scansTotal + 1 };
      vi.advanceTimersByTime(1_000);
      expect(beat()).not.toBe(afterSkip);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves idle once any signal registers", async () => {
    render(<RadarDetectorScreen confidence={0.2} audioEnabled={false} />);
    expect(phase()).toBe("idle");
    await waitFor(() => expect(phase()).toBe("live"));
  });

  it("shows no number, at any signal", async () => {
    render(<RadarDetectorScreen confidence={0.27} audioEnabled={false} />);
    await waitFor(() => expect(phase()).toBe("live"));
    expect(screen.queryByText(/\d/)).not.toBeInTheDocument();
  });

  it("changes the idle word once scanning begins, even at a zero meter", async () => {
    const view = render(
      <RadarDetectorScreen
        confidence={0}
        audioEnabled={false}
        initializing={true}
      />,
    );
    const starting = status();
    // The meter is quiescent, so this transition must wake the parked loop
    // and flush with no level change behind it.
    view.rerender(
      <RadarDetectorScreen
        confidence={0}
        audioEnabled={false}
        initializing={false}
      />,
    );
    await waitFor(() => expect(status()).not.toBe(starting));
    expect(phase()).toBe("idle");
  });

  it("feeds the beeper the raw signal while audio is enabled", async () => {
    beeperUpdate.mockClear();
    render(<RadarDetectorScreen confidence={0.8} audioEnabled={true} />);
    await waitFor(() =>
      expect(beeperUpdate).toHaveBeenCalledWith(0.8, expect.any(Number)),
    );
  });

  it("silences the beeper the moment the signal drops, ahead of the meter's decay", async () => {
    beeperUpdate.mockClear();
    const view = render(
      <RadarDetectorScreen confidence={0.8} audioEnabled={true} />,
    );
    await waitFor(() =>
      expect(beeperUpdate).toHaveBeenCalledWith(0.8, expect.any(Number)),
    );

    // The detection disappears. The peak-hold keeps the brackets closed for
    // seconds, but the audio must go silent immediately.
    view.rerender(<RadarDetectorScreen confidence={0} audioEnabled={true} />);
    beeperUpdate.mockClear();
    await waitFor(() => expect(beeperUpdate).toHaveBeenCalled());
    expect(beeperUpdate).toHaveBeenLastCalledWith(0, expect.any(Number));
    // The decaying meter is still nonzero: the brackets have not let go.
    expect(phase()).toBe("tail");
  });

  it("feeds the beeper silence when audio is disabled", async () => {
    beeperUpdate.mockClear();
    render(<RadarDetectorScreen confidence={0.8} audioEnabled={false} />);
    await waitFor(() => expect(beeperUpdate).toHaveBeenCalled());
    expect(beeperUpdate).toHaveBeenLastCalledWith(0, expect.any(Number));
  });

  it("never beeps at a signal the meter does not indicate", () => {
    // The meter and the beeper are fed the same raw signal, and the peak-held
    // level is always at least that raw value. So as long as the audio floor
    // sits at or above the contact threshold, an audible beep implies the
    // brackets have already closed. Guards against retuning AUDIO_FLOOR below
    // CONTACT_THRESHOLD, which would let the beeper sound over an idle screen.
    expect(isAudible(CONTACT_THRESHOLD)).toBe(false);
    expect(isAudible(CONTACT_THRESHOLD / 2)).toBe(false);
  });
});

describe("RadarDetectorScreen raw confidence readout", () => {
  it("shows the raw model score, and drops it the moment the detection clears", async () => {
    const view = render(
      <RadarDetectorScreen
        confidence={0.8}
        audioEnabled={false}
        rawConfidence={0.9}
      />,
    );
    expect(screen.getByText("0.90")).toBeInTheDocument();
    await waitFor(() => expect(phase()).toBe("live"));

    // No peak-hold on the score, even though the meter is still decaying.
    view.rerender(
      <RadarDetectorScreen
        confidence={0}
        audioEnabled={false}
        rawConfidence={0}
      />,
    );
    expect(screen.getByText("0.00")).toBeInTheDocument();
    await waitFor(() => expect(phase()).toBe("tail"));
  });

  it("takes the score off screen when the option turns off", () => {
    const view = render(
      <RadarDetectorScreen
        confidence={0}
        audioEnabled={false}
        rawConfidence={0}
      />,
    );
    expect(screen.getByTestId("raw-score")).toBeInTheDocument();
    view.rerender(<RadarDetectorScreen confidence={0} audioEnabled={false} />);
    expect(screen.queryByTestId("raw-score")).not.toBeInTheDocument();
  });
});

/** Test contact; the bitmap is a cast fake because jsdom has no ImageBitmap
 * and the component only reads width/height and draws it (draw is skipped
 * when jsdom's canvas has no 2d context). */
const testContact = (direction: Contact["direction"]): Contact => ({
  image: { width: 320, height: 240, close: () => {} } as unknown as ImageBitmap,
  score: 0.85,
  signal: 0.5,
  box: { xmin: 0.1, ymin: 0.4, xmax: 0.3, ymax: 0.6 },
  direction,
  at: 0,
});

describe("RadarDetectorScreen contact photo", () => {
  it("moves the class name to the line once a photo takes its place in the brackets", async () => {
    render(
      <RadarDetectorScreen
        confidence={0.5}
        audioEnabled={false}
        detectedLabel="POLICE"
        direction="left"
        contact={testContact("left")}
      />,
    );
    await waitFor(() => expect(line()).toMatch(/^POLICE ./));
  });

  it("leaves only the side on the line while the brackets hold the name", async () => {
    render(
      <RadarDetectorScreen
        confidence={0.5}
        audioEnabled={false}
        detectedLabel="POLICE"
        direction="left"
      />,
    );
    await waitFor(() => expect(line()).not.toBe(""));
    expect(line()).not.toContain("POLICE");
    expect(screen.queryByTestId("contact-card")).not.toBeInTheDocument();
  });

  it("holds the side through the decay tail", async () => {
    beeperUpdate.mockClear();
    const view = render(
      <RadarDetectorScreen
        confidence={0.5}
        audioEnabled={false}
        detectedLabel="POLICE"
        direction="left"
      />,
    );
    await waitFor(() => expect(line()).not.toBe(""));
    const held = line();

    view.rerender(<RadarDetectorScreen confidence={0} audioEnabled={false} />);
    // A zero fed to the beeper proves the loop ticked past the rerender.
    await waitFor(() =>
      expect(beeperUpdate).toHaveBeenCalledWith(0, expect.any(Number)),
    );
    expect(line()).toBe(held);
  });

  it("starts with the card hidden until the rAF loop lights it", () => {
    render(
      <RadarDetectorScreen
        confidence={0}
        audioEnabled={false}
        contact={testContact("left")}
      />,
    );
    // Visibility is CSS-driven from the root's data-contact attribute, which
    // the rAF loop owns; before a tick it must read false.
    expect(
      screen.getByTestId("contact-card").closest("[data-contact]"),
    ).toHaveAttribute("data-contact", "false");
  });
});

describe("RadarDetectorScreen rAF loop", () => {
  it("hides a contact once the meter has fully decayed to zero", async () => {
    beeperUpdate.mockClear();
    render(
      <RadarDetectorScreen
        confidence={0}
        audioEnabled={false}
        contact={testContact("left")}
      />,
    );
    // The photo is meter-gated: at zero it is hidden. Let the rAF loop tick
    // first so this is not just the pre-tick default.
    await waitFor(() => expect(beeperUpdate).toHaveBeenCalled());
    expect(
      screen.getByTestId("contact-card").closest("[data-contact]"),
    ).toHaveAttribute("data-contact", "false");
  });

  // Idle scanning is the dominant state of a drive, so the screen must
  // schedule no animation frames at all once its meter has settled. Counted
  // off requestAnimationFrame rather than through the beeper, which runs its
  // own loop and would go quiet whether or not the meter's did.
  it("schedules no animation frames once the meter is idle", async () => {
    const scheduled = vi.spyOn(window, "requestAnimationFrame");
    render(<RadarDetectorScreen confidence={0} audioEnabled={true} />);
    // Each loop runs one tick to flush its initial state, then parks.
    await waitFor(() => expect(scheduled).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 100));
    const settled = scheduled.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(scheduled.mock.calls.length).toBe(settled);
  });

  it("wakes the parked loop when a signal arrives", async () => {
    beeperUpdate.mockClear();
    const view = render(
      <RadarDetectorScreen confidence={0} audioEnabled={true} />,
    );
    await waitFor(() => expect(beeperUpdate).toHaveBeenCalledTimes(1));

    view.rerender(<RadarDetectorScreen confidence={0.9} audioEnabled={true} />);
    await waitFor(() => expect(phase()).toBe("live"));
    expect(beeperUpdate).toHaveBeenLastCalledWith(0.9, expect.any(Number));
  });
});

describe("RadarDetectorScreen detected class", () => {
  it("names the detected class in the brackets", async () => {
    render(
      <RadarDetectorScreen
        confidence={0.6}
        audioEnabled={false}
        detectedLabel="PERSON"
      />,
    );
    await waitFor(() => expect(status()).toBe("PERSON"));
  });

  it("holds the class through the meter's decay after the detection clears", async () => {
    beeperUpdate.mockClear();
    const view = render(
      <RadarDetectorScreen
        confidence={0.8}
        audioEnabled={false}
        detectedLabel="POLICE"
      />,
    );
    await waitFor(() => expect(status()).toBe("POLICE"));

    // The detection clears, so the label goes away, but the peak-held meter is
    // still decaying. The word must not snap back while the brackets hold.
    view.rerender(<RadarDetectorScreen confidence={0} audioEnabled={false} />);
    // The beeper is fed the raw signal on every awake tick, so a zero there
    // proves the loop has actually ticked past the rerender. Asserting
    // straight after the rerender would pass without the hold, since no frame
    // would have run yet.
    await waitFor(() =>
      expect(beeperUpdate).toHaveBeenCalledWith(0, expect.any(Number)),
    );
    expect(status()).toBe("POLICE");
  });

  it("lets go of the class once the meter reaches zero", async () => {
    // Starts just above CONTACT_THRESHOLD so the peak decays to zero in a
    // fraction of a second. A full-strength signal would take DECAY_PER_SEC
    // seconds to fall the whole way and turn this into a multi-second test
    // without exercising anything the small one does not.
    const view = render(
      <RadarDetectorScreen
        confidence={CONTACT_THRESHOLD * 2}
        audioEnabled={false}
        detectedLabel="POLICE"
      />,
    );
    await waitFor(() => expect(status()).toBe("POLICE"));

    view.rerender(<RadarDetectorScreen confidence={0} audioEnabled={false} />);
    await waitFor(() => expect(phase()).toBe("idle"));
    expect(status()).not.toBe("POLICE");
  });

  it("swaps to a new class when a more confident one takes over", async () => {
    const view = render(
      <RadarDetectorScreen
        confidence={0.6}
        audioEnabled={false}
        detectedLabel="POLICE"
      />,
    );
    await waitFor(() => expect(status()).toBe("POLICE"));

    view.rerender(
      <RadarDetectorScreen
        confidence={0.9}
        audioEnabled={false}
        detectedLabel="PERSON"
      />,
    );
    await waitFor(() => expect(status()).toBe("PERSON"));
  });
});
