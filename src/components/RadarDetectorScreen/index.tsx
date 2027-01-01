import { useEffect, useRef } from "react";
import type { CSSProperties } from "react";
import type { Contact, DebugSnapshot } from "@/context/DetectionContext";
import type { ContactDirection } from "@/lib/radarSignal";
import { initialMeterState, signalColor, stepMeter } from "@/lib/radarSignal";
import { useRadarBeeper } from "@/utils/useRadarBeeper";
import {
  DIRECTION_PHRASE,
  HEARTBEAT_POLL_MS,
  RAW_CONFIDENCE_DECIMALS,
} from "./consts";

export * from "./consts";

type RadarDetectorScreenProps = {
  /** Raw signal strength in [0, 1]. */
  confidence: number;
  audioEnabled: boolean;
  contact?: Contact;
  /** Detection has not started yet; the brackets read STARTING UP. */
  initializing?: boolean;
  /**
   * The model half sees something short of a detection. Brings the idle word
   * up to full brightness and changes nothing else.
   */
  faint?: boolean;
  /** Raw model score, shown in a corner with no peak-hold. */
  rawConfidence?: number;
  /** Class the brackets name. Clears through the decay tail. */
  detectedLabel?: string;
  /** Side of the road the detection is on. Clears through the decay tail. */
  direction?: ContactDirection;
  /** Per-frame diagnostics, polled for the idle heartbeat. None, no heartbeat. */
  getDebug?: () => DebugSnapshot;
  /** Whether something sits along the bottom of the glass to keep clear of. */
  footerReserved?: boolean;
};

/** Bracket color: the loop's, or dim amber while there is nothing to hold. */
const BRACKET_COLOR = "var(--lock-color, rgb(255 179 64 / 0.4))";

/** Bracket stroke, thickening as the signal strengthens. */
const BRACKET_WIDTH = "calc(2px + 4px * var(--lock, 0))";

/** One style per corner: the two sides that meet there, and nothing else. */
const CORNERS: readonly CSSProperties[] = [
  {
    top: 0,
    left: 0,
    borderTopWidth: BRACKET_WIDTH,
    borderLeftWidth: BRACKET_WIDTH,
    borderTopLeftRadius: 8,
  },
  {
    top: 0,
    right: 0,
    borderTopWidth: BRACKET_WIDTH,
    borderRightWidth: BRACKET_WIDTH,
    borderTopRightRadius: 8,
  },
  {
    bottom: 0,
    left: 0,
    borderBottomWidth: BRACKET_WIDTH,
    borderLeftWidth: BRACKET_WIDTH,
    borderBottomLeftRadius: 8,
  },
  {
    bottom: 0,
    right: 0,
    borderBottomWidth: BRACKET_WIDTH,
    borderRightWidth: BRACKET_WIDTH,
    borderBottomRightRadius: 8,
  },
];

/**
 * The idle heartbeat: the corner matching `data-beat` brightens, and the beat
 * advances once per frame the detector answers. Indexed like CORNERS, in the
 * order that walks the lit corner clockwise.
 */
const CORNER_BEAT: readonly string[] = [
  "group-data-[phase=idle]:group-data-[beat=0]:border-hud-amber/80!",
  "group-data-[phase=idle]:group-data-[beat=1]:border-hud-amber/80!",
  "group-data-[phase=idle]:group-data-[beat=3]:border-hud-amber/80!",
  "group-data-[phase=idle]:group-data-[beat=2]:border-hud-amber/80!",
];

/**
 * The brackets' box. Padding is the meter: it shrinks as `--lock` rises, so
 * the brackets tighten around whatever they hold. `--pos` drives both `left`
 * and the box's own translate, which reaches toward an edge without ever
 * crossing it, whatever the box's width.
 */
const FRAME_STYLE: CSSProperties = {
  left: "var(--pos)",
  translate: "calc(var(--pos) * -1) -50%",
  paddingInline: "calc(2.5vmin + 9vmin * (1 - var(--lock, 0)))",
  paddingBlock: "calc(1.5vmin + 5vmin * (1 - var(--lock, 0)))",
};

/**
 * Fullscreen detection instrument: brackets that close around what the camera
 * found and tighten as the signal strengthens. A rAF loop peak-holds the
 * confidence and writes straight to the DOM, off React's render path; it parks
 * once the meter is quiescent, which is the dominant state of a session.
 */
export const RadarDetectorScreen = ({
  confidence,
  audioEnabled,
  contact,
  initializing,
  faint,
  rawConfidence,
  detectedLabel,
  direction,
  getDebug,
  footerReserved,
}: RadarDetectorScreenProps) => {
  const confidenceRef = useRef(confidence);
  const contactRef = useRef(contact);
  const initializingRef = useRef(initializing);
  const detectedLabelRef = useRef(detectedLabel);
  const directionRef = useRef(direction);
  const meterRef = useRef(initialMeterState());
  const lastTimeRef = useRef<number | undefined>(undefined);
  const statusRef = useRef<HTMLSpanElement>(null);
  const lineRef = useRef<HTMLSpanElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const cropCanvasRef = useRef<HTMLCanvasElement>(null);
  // Restarts the parked rAF loop; a no-op while it is already running.
  const wakeRef = useRef<() => void>(() => {});

  // Takes the raw signal, so the beeps cut off with the detection.
  useRadarBeeper(confidence, audioEnabled);

  // Refs may not be written during render; each mirror also wakes the loop.
  useEffect(() => {
    confidenceRef.current = confidence;
    wakeRef.current();
  }, [confidence]);

  useEffect(() => {
    contactRef.current = contact;
    wakeRef.current();
  }, [contact]);

  useEffect(() => {
    initializingRef.current = initializing;
    wakeRef.current();
  }, [initializing]);

  useEffect(() => {
    detectedLabelRef.current = detectedLabel;
    wakeRef.current();
  }, [detectedLabel]);

  useEffect(() => {
    directionRef.current = direction;
    wakeRef.current();
  }, [direction]);

  // The canvas takes the bitmap's intrinsic size; CSS scales it to the brackets.
  useEffect(() => {
    const canvas = cropCanvasRef.current;
    if (!canvas || !contact) {
      return;
    }
    // A closed ImageBitmap reports 0x0 dimensions; drawImage would throw.
    if (contact.image.width === 0) {
      return;
    }
    canvas.width = contact.image.width;
    canvas.height = contact.image.height;
    const context = canvas.getContext("2d");
    if (!context) {
      return;
    }
    context.drawImage(contact.image, 0, 0);
  }, [contact]);

  // Steps on answered frames rather than on a clock, so a detector that has
  // stopped answering stops the heartbeat instead of animating over a fault.
  // A scan-gate skip is an answer too, or a still scene would read as frozen.
  useEffect(() => {
    if (!getDebug) {
      return;
    }
    const answered = () => {
      const { scansTotal, skipsTotal } = getDebug();
      return scansTotal + skipsTotal;
    };
    let seen = answered();
    let beat = 0;
    const poll = window.setInterval(() => {
      const now = answered();
      if (now === seen) {
        return;
      }
      seen = now;
      beat = (beat + 1) % CORNERS.length;
      const screen = screenRef.current;
      if (screen) {
        screen.dataset.beat = String(beat);
      }
    }, HEARTBEAT_POLL_MS);
    return () => window.clearInterval(poll);
  }, [getDebug]);

  useEffect(() => {
    let disposed = false;
    let running = false;
    let frame = 0;
    // Values behind the last flush, so a steady signal does not churn the DOM.
    let writtenLevel: number | undefined;
    let writtenContactShown: boolean | undefined;
    let writtenStatus: string | undefined;
    let writtenLine: string | undefined;
    let writtenPhase: string | undefined;

    const tick = (now: number) => {
      const last = lastTimeRef.current ?? now;
      // Clamp dt so a backgrounded tab that resumes does not decay a huge step.
      const dtSec = Math.min(0.05, (now - last) / 1000);
      lastTimeRef.current = now;

      const { state, display } = stepMeter(
        meterRef.current,
        {
          signal: confidenceRef.current,
          detectedLabel: detectedLabelRef.current,
          direction: directionRef.current,
          contactPresent: contactRef.current !== undefined,
        },
        dtSec,
      );
      meterRef.current = state;
      const { level, hasSignal, contactShown, heldDirection } = display;

      // "Alert" is the fallback for a signal with no class to name.
      const statusText = hasSignal
        ? (display.heldLabel ?? "Alert")
        : initializingRef.current === true
          ? "Starting up"
          : "Scanning";

      // A photo takes the name's place in the brackets, so the line carries it.
      const where =
        heldDirection !== undefined ? DIRECTION_PHRASE[heldDirection] : "";
      const lineText = !hasSignal
        ? ""
        : contactShown
          ? `${statusText} ${where}`.trim()
          : where;

      // The tail is the peak-hold draining after the detection itself cleared.
      const phase = !hasSignal
        ? "idle"
        : confidenceRef.current > 0
          ? "live"
          : "tail";

      if (
        level !== writtenLevel ||
        contactShown !== writtenContactShown ||
        statusText !== writtenStatus ||
        lineText !== writtenLine ||
        phase !== writtenPhase
      ) {
        writtenLevel = level;
        writtenContactShown = contactShown;
        writtenStatus = statusText;
        writtenLine = lineText;
        writtenPhase = phase;

        const status = statusRef.current;
        if (status) {
          status.textContent = statusText;
        }
        const line = lineRef.current;
        if (line) {
          line.textContent = lineText;
        }

        // Everything else is CSS reading these off the root.
        const screen = screenRef.current;
        if (screen) {
          if (hasSignal) {
            screen.style.setProperty("--lock", level.toFixed(3));
            screen.style.setProperty("--lock-color", signalColor(level));
          } else {
            screen.style.removeProperty("--lock");
            screen.style.removeProperty("--lock-color");
          }
          screen.dataset.phase = phase;
          screen.dataset.alert = String(display.alert);
          screen.dataset.contact = String(contactShown);
          screen.dataset.direction = hasSignal
            ? (heldDirection ?? "ahead")
            : "ahead";
        }
      }

      // Park once quiescent: every write above is a fixed point from here.
      if (confidenceRef.current === 0 && level === 0) {
        running = false;
        lastTimeRef.current = undefined;
        return;
      }
      frame = window.requestAnimationFrame(tick);
    };

    const wake = () => {
      if (disposed || running) {
        return;
      }
      running = true;
      frame = window.requestAnimationFrame(tick);
    };
    wakeRef.current = wake;
    wake();
    return () => {
      disposed = true;
      window.cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div
      ref={screenRef}
      data-phase="idle"
      data-alert="false"
      data-contact="false"
      data-direction="ahead"
      data-starting={initializing === true}
      data-faint={faint === true}
      className={`group absolute inset-0 flex flex-col bg-surface pt-16 [--pos:50%] data-[direction=left]:[--pos:10%] data-[direction=right]:[--pos:90%] ${
        footerReserved ? "pb-24" : "pb-[3vh]"
      }`}
    >
      <div className="relative min-h-0 flex-1">
        {/* Idle, the minimums hold the brackets open across the glass. A
            signal drops them, and the box falls to its content plus padding.
            The idle word recedes to a trace so an empty road is a quiet
            screen; STARTING UP stays readable because it is news. */}
        <div
          data-testid="lock-brackets"
          className="absolute top-1/2 flex min-h-full min-w-[85%] items-center justify-center transition-[min-width,min-height,left,translate,padding,opacity] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-[phase=live]:min-h-0 group-data-[phase=live]:min-w-0 group-data-[phase=tail]:min-h-0 group-data-[phase=tail]:min-w-0 group-data-[phase=tail]:opacity-55 motion-reduce:transition-none"
          style={FRAME_STYLE}
        >
          {CORNERS.map((corner, index) => (
            <div
              key={index}
              className={`absolute size-[min(7vmin,2.25rem)] ${CORNER_BEAT[index]}`}
              style={{ ...corner, borderColor: BRACKET_COLOR }}
            />
          ))}
          <div
            className="absolute inset-0 rounded-lg border-[1.5px] opacity-0 transition-opacity duration-300 group-data-[alert=true]:opacity-60 motion-reduce:transition-none"
            style={{ borderColor: BRACKET_COLOR }}
          />
          <span
            ref={statusRef}
            data-testid="signal-status"
            className="whitespace-nowrap text-[min(16vh,11vw,7rem)] font-bold uppercase leading-none text-white/10 transition-colors duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-[contact=true]:hidden group-data-[phase=idle]:group-data-[starting=true]:text-white/60 group-data-[phase=idle]:group-data-[faint=true]:text-white group-data-[phase=live]:text-white group-data-[phase=live]:duration-150 group-data-[phase=tail]:text-white motion-reduce:transition-none"
          >
            {initializing ? "Starting up" : "Scanning"}
          </span>
          {contact && (
            <canvas
              ref={cropCanvasRef}
              data-testid="contact-card"
              className="hidden h-[36vh] w-auto max-w-[44vw] rounded object-contain group-data-[contact=true]:block portrait:h-[22vh] portrait:max-w-[64vw]"
            />
          )}
        </div>
      </div>
      <div className="relative flex h-[20vh] shrink-0 items-center justify-center transition-opacity duration-500 group-data-[phase=tail]:opacity-55 motion-reduce:transition-none">
        <span
          ref={lineRef}
          data-testid="signal-line"
          className="whitespace-nowrap rounded-[0.2em] px-[0.5em] py-[0.12em] text-[min(13vh,6.5vw,4.5rem)] font-bold uppercase leading-none text-white transition-colors duration-300 group-data-[alert=true]:bg-(--lock-color) group-data-[alert=true]:text-surface motion-reduce:transition-none"
        />
      </div>
      {rawConfidence !== undefined && (
        <span
          data-testid="raw-score"
          className={`absolute left-4 text-lg font-semibold tabular-nums text-white/70 ${
            footerReserved ? "bottom-24" : "bottom-3"
          }`}
        >
          {rawConfidence.toFixed(RAW_CONFIDENCE_DECIMALS)}
        </span>
      )}
    </div>
  );
};
