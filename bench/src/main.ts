// The unqualified entrypoints, as the app imports them: the per-subset files
// ship no unicode-range and would fight over the family.
import "@fontsource/rajdhani/500.css";
import "@fontsource/rajdhani/600.css";
import "@fontsource/rajdhani/700.css";
import "./styles.css";
import {
  BASELINE_ID,
  BASELINE_SPEC,
  candidateSpecs,
  tickedByDefault,
} from "./candidates";
import { runGpuLab } from "./extensions/lab";
import { framesFromFiles, MAX_FRAMES, syntheticFrame } from "./frames";
import type { Frame } from "./frames";
import { publicInfo, runBenchmark } from "./harness";
import { parseParams, protocolFor } from "./params";
import type { BenchMode } from "./params";
import {
  emptyResults,
  loadSavedResults,
  pickHeadline,
  saveResults,
  serializeResults,
} from "./results";
import type { BenchResults } from "./results";
import {
  el,
  renderCandidates,
  renderDevice,
  renderErrors,
  renderHeadline,
  renderNeeds,
  renderProfile,
} from "./ui";
import { spawnBenchWorker } from "./workerClient";
import type { GpuProbe } from "./worker/types";

const HIDDEN_REASON =
  "the page went into the background, where the browser slows it down. Keep it open and on screen, then run again.";

const params = parseParams(location.search, location.href);
const specs = candidateSpecs(params);

let results: BenchResults = loadSavedResults() ?? emptyResults();
let probe: GpuProbe | undefined;
let mode: BenchMode = params.mode;
let frames: Frame[] = [];
/** Set while a benchmark, profile or lab run owns the page. */
let busy: AbortController | undefined;

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// ---- static structure ----

const root = document.getElementById("app");
if (!root) {
  throw new Error("The page is missing its root element");
}

const deviceSlot = el("div");
const resultsSlot = el("div");
const progress = el("p", "progress");
const framesNote = el("p", "small");
const candidateList = el("div");
const output = el("textarea");
output.readOnly = true;
output.rows = 6;
output.setAttribute("aria-label", "Results");
const copyNote = el("p", "small");

const button = (label: string, className = ""): HTMLButtonElement => {
  const element = el("button", className, label);
  element.type = "button";
  return element;
};

const runButton = button("Run benchmark", "primary");
const stopButton = button("Stop");
const profileButton = button("Run per-node profile");
const labButton = button("Run GPU lab");
const quickButton = button("Quick");
const fullButton = button("Full");
const copyButton = button("Copy results", "primary");
const shareButton = button("Share results");
const clearFramesButton = button("Remove added frames");
const clearResultsButton = button("Clear results");

const fileInput = el("input");
fileInput.type = "file";
fileInput.multiple = true;
fileInput.accept = "image/*,video/*";
const fileButton = el(
  "label",
  "file-button",
  "Add photos or videos",
  fileInput,
);

/** Ticked state per candidate id, kept across mode changes the user did not make. */
const ticked = new Map<string, boolean>();

// ---- rendering ----

const setProgress = (text: string) => {
  progress.textContent = text;
};

const renderResults = () => {
  resultsSlot.replaceChildren(
    ...[
      renderHeadline(results),
      renderCandidates(results),
      renderProfile(results),
      renderErrors(results),
    ].filter((section) => section !== undefined),
  );
  resultsSlot.className = "panel-stack";
  output.value = serializeResults(results);
};

const renderFramesNote = () => {
  const added = frames.filter((frame) => frame.kind !== "synthetic").length;
  framesNote.textContent =
    added === 0
      ? "Using the built-in test card: a drawn road scene, the same on every device."
      : `Using the built-in test card plus ${added} of your frames.`;
  clearFramesButton.disabled = added === 0 || busy !== undefined;
};

const renderCandidateList = () => {
  candidateList.replaceChildren(
    ...specs.map((spec) => {
      const box = el("input");
      box.type = "checkbox";
      box.checked =
        ticked.get(spec.id) ?? tickedByDefault(spec.id, { ...params, mode });
      box.addEventListener("change", () => ticked.set(spec.id, box.checked));
      return el(
        "label",
        "choice",
        box,
        el(
          "span",
          "",
          el("div", "choice-name", spec.id),
          el("div", "small", spec.description),
        ),
      );
    }),
  );
};

const selectedSpecs = () =>
  specs.filter(
    (spec) =>
      ticked.get(spec.id) ?? tickedByDefault(spec.id, { ...params, mode }),
  );

const renderControls = () => {
  const idle = busy === undefined;
  const usable = probe?.supported === true;
  runButton.disabled = !idle || !usable;
  profileButton.disabled = !idle || !usable;
  labButton.disabled = !idle;
  labButton.textContent = "Run GPU lab";
  stopButton.disabled = idle;
  fileInput.disabled = !idle;
  quickButton.disabled = !idle || mode === "quick";
  fullButton.disabled = !idle || mode === "full";
  renderFramesNote();
};

const commit = (next: BenchResults) => {
  results = { ...next, measuredAt: new Date().toISOString() };
  saveResults(results);
  renderResults();
};

// ---- running ----

/** Keep the screen on for a run; a dimmed phone throttles like a hidden tab. */
const holdWakeLock = async (): Promise<() => void> => {
  try {
    const lock = await navigator.wakeLock?.request("screen");
    return () => void lock?.release().catch(() => undefined);
  } catch {
    return () => undefined;
  }
};

/**
 * Run one exclusive job: marks the page busy, holds the screen on, and makes
 * sure the controls come back whatever happens inside.
 */
const exclusive = async (job: (signal: AbortSignal) => Promise<void>) => {
  if (busy) {
    return;
  }
  const controller = new AbortController();
  busy = controller;
  renderControls();
  const releaseWakeLock = await holdWakeLock();
  try {
    await job(controller.signal);
  } catch (error) {
    setProgress(`Failed: ${describe(error)}`);
    commit({
      ...results,
      errors: [...results.errors, { where: "page", message: describe(error) }],
    });
  } finally {
    releaseWakeLock();
    busy = undefined;
    renderControls();
  }
};

document.addEventListener("visibilitychange", () => {
  if (document.hidden && busy) {
    busy.abort(new Error(HIDDEN_REASON));
  }
});

const frameCounts = () => ({
  synthetic: frames.filter((frame) => frame.kind === "synthetic").length,
  image: frames.filter((frame) => frame.kind === "image").length,
  video: frames.filter((frame) => frame.kind === "video").length,
});

const startBenchmark = () =>
  exclusive(async (signal) => {
    const candidates = selectedSpecs();
    if (candidates.length === 0) {
      setProgress("Tick at least one candidate first.");
      return;
    }
    const protocol = protocolFor(mode, params.overrides);
    // A new run replaces the last run's measurements but keeps the profile and
    // the lab report, which are separate asks.
    let current: BenchResults = {
      ...emptyResults(),
      probe,
      mode,
      protocol,
      frames: frameCounts(),
      profile: results.profile,
      lab: results.lab,
    };
    commit(current);
    const outcome = await runBenchmark({
      modelUrl: params.modelUrl,
      protocol,
      scanTimeoutMs: params.scanTimeoutMs,
      frames,
      candidates,
      signal,
      onProgress: setProgress,
      onCandidate: (candidate, errors) => {
        const all = [...current.candidates, candidate];
        current = {
          ...current,
          candidates: all,
          headline: pickHeadline(all),
          errors,
        };
        commit(current);
      },
    });
    const info = outcome.baselineInfo;
    commit({
      ...current,
      model: info && {
        url: info.weights.url,
        bytes: info.weights.bytes,
        fromCache: info.weights.fromCache,
      },
      baseline: info && {
        info: publicInfo(info),
        classes: info.classes.map((entry) => entry.label),
        loadsMs: outcome.baselineLoadsMs,
      },
      errors: outcome.errors,
      aborted: outcome.aborted,
    });
    resultsSlot.scrollIntoView({ block: "start" });
    setProgress(
      outcome.aborted === undefined
        ? "Done. Tap Copy results and paste them into the chat."
        : `Stopped: ${outcome.aborted}`,
    );
  });

const startProfile = () =>
  exclusive(async (signal) => {
    const spec =
      params.profileRunner === BASELINE_ID
        ? BASELINE_SPEC
        : (specs.find((entry) => entry.id === params.profileRunner) ??
          BASELINE_SPEC);
    const worker = spawnBenchWorker(params.scanTimeoutMs);
    try {
      const info = await worker.load(params.modelUrl, spec, {
        profile: true,
        onProgress: (text) => setProgress(`Profile: ${text}`),
      });
      for (let scan = 0; scan < params.profileScans; scan += 1) {
        if (signal.aborted) {
          throw new Error(describe(signal.reason));
        }
        setProgress(
          `Profile: timed scan ${scan + 1} of ${params.profileScans}`,
        );
        const frame = frames[scan % frames.length];
        await worker.scan(await createImageBitmap(frame.bitmap));
      }
      const profile = await worker.endProfile();
      commit({
        ...results,
        probe,
        profile: { ...profile, runner: spec.id, loadMs: info.loadMs },
      });
      setProgress(
        profile.nodes.gpuTimed
          ? "Profile done. It is part of the results you copy."
          : "Profile done, but this device did not time its GPU work.",
      );
    } finally {
      await worker.close();
    }
  });

const startLab = () =>
  exclusive(async () => {
    const lab = await runGpuLab({
      onProgress: (text) => setProgress(`GPU lab: ${text}`),
      quick: mode === "quick",
    });
    commit({ ...results, probe, lab });
    setProgress("GPU lab done. It is part of the results you copy.");
  });

const addFiles = (files: File[]) =>
  exclusive(async () => {
    const loaded = await framesFromFiles(files, {
      videoEverySec: protocolFor(mode, params.overrides).videoEverySec,
      room: MAX_FRAMES - frames.length,
      onProgress: setProgress,
    });
    frames = [...frames, ...loaded.frames];
    const notes = [
      `Frames added: ${loaded.frames.length}.`,
      loaded.tooSmall > 0 &&
        `Skipped ${loaded.tooSmall} smaller than 512 pixels on a side.`,
      loaded.unreadable > 0 &&
        `${loaded.unreadable} could not be read by this browser.`,
      loaded.limited && `Stopped at the ${MAX_FRAMES} frame limit.`,
    ];
    setProgress(notes.filter((note) => note !== false).join(" "));
  });

const copyResults = async () => {
  const text = serializeResults(results);
  try {
    await navigator.clipboard.writeText(text);
    copyNote.textContent = `Copied ${text.length.toLocaleString()} characters. Paste them into the chat.`;
  } catch {
    // No clipboard access: leave the text selected so a long press can copy it.
    output.focus();
    output.select();
    copyNote.textContent =
      "This browser would not copy by itself. The text below is selected: copy it by hand.";
  }
};

// ---- wiring ----

runButton.addEventListener("click", () => void startBenchmark());
profileButton.addEventListener("click", () => void startProfile());
labButton.addEventListener("click", () => void startLab());
stopButton.addEventListener("click", () =>
  busy?.abort(new Error("you tapped Stop.")),
);
copyButton.addEventListener("click", () => void copyResults());
shareButton.addEventListener("click", () => {
  void navigator
    .share({ title: "dashradar benchmark", text: serializeResults(results) })
    .catch(() => undefined);
});
fileInput.addEventListener("change", () => {
  const files = [...(fileInput.files ?? [])];
  fileInput.value = "";
  if (files.length > 0) {
    void addFiles(files);
  }
});
clearFramesButton.addEventListener("click", () => {
  frames
    .filter((frame) => frame.kind !== "synthetic")
    .forEach((frame) => frame.bitmap.close());
  frames = frames.filter((frame) => frame.kind === "synthetic");
  renderFramesNote();
});
clearResultsButton.addEventListener("click", () => {
  if (!busy) {
    commit(emptyResults());
    setProgress("");
  }
});
const setMode = (next: BenchMode) => {
  mode = next;
  renderCandidateList();
  renderControls();
};
quickButton.addEventListener("click", () => setMode("quick"));
fullButton.addEventListener("click", () => setMode("full"));

root.append(
  el(
    "header",
    "",
    el("h1", "", "dashradar scan benchmark"),
    el(
      "p",
      "lede",
      "Times one scan of the road on this phone, the way the app does it today and each way we are trying to make it faster, and checks that every way finds the same things. A scan of the shipping model is about 28.7 billion multiply-adds over 1,028 image tokens.",
    ),
  ),
  renderNeeds(),
  deviceSlot,
  el(
    "section",
    "",
    el("h2", "", "Frames"),
    framesNote,
    fileButton,
    clearFramesButton,
    el(
      "p",
      "small",
      "Your photos and videos never leave this phone. They are read here, in this page, and the results hold numbers only: no pictures, no file names, nothing from a photo's details.",
    ),
  ),
  el(
    "section",
    "",
    el("h2", "", "Run"),
    el("div", "row", quickButton, fullButton),
    el(
      "p",
      "small",
      "Quick takes several minutes. Full runs more scans and every candidate. Keep the page on screen; the phone will get warm.",
    ),
    el("details", "", el("summary", "", "Choose candidates"), candidateList),
    runButton,
    stopButton,
    progress,
  ),
  resultsSlot,
  el(
    "section",
    "",
    el("h2", "", "Send it back"),
    copyButton,
    "share" in navigator && shareButton,
    copyNote,
    output,
  ),
  el(
    "section",
    "",
    el("h2", "", "More measurements"),
    profileButton,
    el(
      "p",
      "small",
      "Times every step inside the model on this phone's GPU. Under a minute.",
    ),
    labButton,
    clearResultsButton,
  ),
  el(
    "footer",
    "",
    `Build ${__COMMIT_SHA__}, onnxruntime-web ${__ORT_VERSION__}. This page is a measuring tool for the dashradar police detector, not part of the app.`,
  ),
);

const renderDeviceSlot = () => {
  deviceSlot.replaceChildren(renderDevice(probe, params));
};

renderDeviceSlot();
renderCandidateList();
renderResults();
renderControls();

const start = async () => {
  setProgress("Checking this device");
  try {
    frames = [await syntheticFrame()];
    const worker = spawnBenchWorker();
    try {
      probe = await worker.probe(params.waiveShaderF16);
    } finally {
      await worker.close();
    }
    setProgress(
      probe.supported ? "Ready." : "This device cannot run the detector.",
    );
  } catch (error) {
    setProgress(`Could not check this device: ${describe(error)}`);
  }
  renderDeviceSlot();
  renderControls();
};

void start();
