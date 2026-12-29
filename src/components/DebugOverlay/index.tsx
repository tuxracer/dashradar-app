import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSettings } from "@/context/SettingsContext";
import type { DebugSnapshot, ModelProgress } from "@/context/DetectionContext";
import type { Size } from "@/lib/detection";
import { isBuiltInModel } from "@/lib/detectionModels";
import type { DetectionClass, DetectionModel } from "@/lib/detectionModels";
import { browserName, deviceKind, readDeviceModel } from "@/lib/deviceInfo";
import type { OperationProfile } from "@/lib/operationProfile";
import type { BackendProbe } from "@/workers/detection/types";
import {
  CLASS_LABELS_MAX,
  FONT_SIZE_MAX_PX,
  FONT_SIZE_MIN_PX,
  FONT_SIZE_STEP_PX,
  OPERATION_ROWS_MAX,
  READOUT_INTERVAL_MS,
  RUNTIME_NAME,
} from "./consts";

export * from "./consts";

/** Props for DebugOverlay. Data is passed in so it renders without the worker. */
type DebugOverlayProps = {
  backendProbe: BackendProbe | undefined;
  /** Per-operation timing, once a profiled session has reported it. */
  operationProfile: OperationProfile | undefined;
  modelProgress: ModelProgress;
  /** The registry entry this session was started on. */
  model: DetectionModel;
  /** What the loaded file names, undefined until a session reports ready. */
  loadedClasses: readonly DetectionClass[] | undefined;
  /** Latest per-frame diagnostics; polled on the readout tick. */
  getDebug: () => DebugSnapshot;
  /** Where the link to a paired computer stands; absent when unpaired. */
  describeRemoteLink?: () => string;
  videoSize: Size | undefined;
  viewportSize: Size;
};

/**
 * Whether the session runs with graph capture. "disabled" means no attempt was
 * made (the flag is off, or the engine is WebKit, which skips it); "failed"
 * means it fell back, with `graphCaptureError` saying why.
 */
const captureSupport = (probe: BackendProbe | undefined): string => {
  if (!probe) {
    return "probing";
  }
  if (probe.graphCapture) {
    return "on";
  }
  return probe.graphCaptureError ? "failed" : "disabled";
};

/**
 * Which weights the session came up on, from the provenance stamped into the
 * file: the registry entry only says which file was asked for, so this is what
 * catches a cache serving a different build.
 */
const modelFile = (probe: BackendProbe | undefined): string => {
  if (!probe) {
    return "probing";
  }
  if (!probe.modelFile) {
    return "unreadable";
  }
  const { release_tag, roboflow_model_id } = probe.modelFile.props;
  return release_tag ?? roboflow_model_id ?? "unstamped";
};

/**
 * What the session detects, from the loaded file and never the registry entry.
 * Labels are spelled out only for a short list, since a general-purpose
 * checkpoint names 80.
 */
const classSummary = (
  classes: readonly DetectionClass[] | undefined,
): string => {
  if (!classes) {
    return "loading";
  }
  return classes.length > CLASS_LABELS_MAX
    ? `${classes.length}`
    : `${classes.length} · ${classes.map(({ label }) => label).join(", ")}`;
};

/** The framework that wrote the file, or undefined when it did not say. */
const exporter = (probe: BackendProbe | undefined): string | undefined => {
  const { producerName, producerVersion } = probe?.modelFile ?? {};
  return producerName && [producerName, producerVersion].join(" ").trim();
};

/** Milliseconds to one decimal place, e.g. "5.6 ms". */
const ms = (value: number): string => `${value.toFixed(1)} ms`;

/**
 * The chrome every panel sits in. Sized in em with no font size of its own, so
 * the whole panel follows the size the overlay fits onto its container.
 */
const PANEL_CLASS =
  "min-w-[14em] rounded-lg border border-white/15 bg-black/70 px-[1em] py-[0.7em] font-mono leading-relaxed text-white/85 backdrop-blur-sm";

/** Whether the panels spill past the box the overlay is given. */
const overflows = (element: HTMLElement): boolean =>
  element.scrollHeight > element.clientHeight ||
  element.scrollWidth > element.clientWidth;

/**
 * The slowest operations of a profiled session, each with its share of all the
 * time measured. The share is what points at a culprit: a device that is slow
 * across the board keeps the same shares as a fast one, while a driver that
 * handles one kind of shader badly shows it as one row swallowing the rest.
 */
const OperationsPanel = ({ profile }: { profile: OperationProfile }) => {
  const totalMs = profile.operations.reduce((sum, { ms }) => sum + ms, 0);
  return (
    <div className={PANEL_CLASS}>
      <div className="mb-1 font-semibold tracking-[0.2em] text-white/60">
        OPERATIONS
      </div>
      <Row label="timed" value={`${ms(totalMs)} · ${profile.scans} scans`} />
      {!profile.gpuTimed && <Row label="gpu timing" value="unsupported" />}
      {profile.operations
        .slice(0, OPERATION_ROWS_MAX)
        .map(({ op, site, ms: opMs, count }) => (
          <Row
            key={`${site}:${op}`}
            label={`${op}${site === "cpu" ? " (cpu)" : ""} ×${Math.round(count)}`}
            value={`${ms(opMs)} · ${totalMs > 0 ? Math.round((opMs / totalMs) * 100) : 0}%`}
          />
        ))}
    </div>
  );
};

/**
 * Which model is running, in two halves that can disagree: what the registry
 * entry asked for (repo, revision, file) and what the loaded bytes turned out
 * to be (stamp, classes, exporter).
 */
const ModelPanel = ({
  model,
  loadedClasses,
  modelProgress,
  backendProbe,
}: Pick<
  DebugOverlayProps,
  "model" | "loadedClasses" | "modelProgress" | "backendProbe"
>) => {
  const download =
    modelProgress.totalBytes > 0
      ? `${Math.round((modelProgress.loadedBytes / modelProgress.totalBytes) * 100)}%`
      : "done";
  const exportedBy = exporter(backendProbe);
  const torch = backendProbe?.modelFile?.props.torch_version;
  return (
    <div className={PANEL_CLASS}>
      <div className="mb-1 font-semibold tracking-[0.2em] text-white/60">
        MODEL
      </div>
      <Row label="repo" value={`${model.owner}/${model.slug}`} />
      <Row label="revision" value={model.revision ?? "plain url"} />
      <Row label="file" value={model.file} />
      <Row
        label="source"
        value={isBuiltInModel(model) ? "built in" : "added"}
      />
      <Row label="download" value={download} />
      <Row label="weights" value={modelFile(backendProbe)} />
      <Row label="classes" value={classSummary(loadedClasses)} />
      {exportedBy && <Row label="exporter" value={exportedBy} />}
      {torch && <Row label="torch" value={torch} />}
    </div>
  );
};

/**
 * The gate's running tally. The raw pair rather than the share alone, because a
 * high rate over four scans means nothing.
 */
const gateScans = ({ scansTotal, skipsTotal }: DebugSnapshot): string => {
  const total = scansTotal + skipsTotal;
  const share = total === 0 ? 0 : Math.round((skipsTotal / total) * 100);
  return `${scansTotal} ran · ${skipsTotal} held · ${share}%`;
};

/** One label/value line in the panel. */
const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex justify-between gap-[1.4em]">
    <span className="text-white/50">{label}</span>
    <span className="text-hud-amber">{value}</span>
  </div>
);

/**
 * Development diagnostics panel, pinned top-left below the wordmark. Data comes
 * in as props, so the panel stays testable without the detection worker.
 */
export const DebugOverlay = ({
  backendProbe,
  operationProfile,
  modelProgress,
  model,
  loadedClasses,
  getDebug,
  describeRemoteLink,
  videoSize,
  viewportSize,
}: DebugOverlayProps) => {
  const { showDebug, throttleInference, sceneChangeGate, profileOperations } =
    useSettings();

  const [debug, setDebug] = useState<DebugSnapshot>(getDebug);
  const [remoteLink, setRemoteLink] = useState<string>();
  useEffect(() => {
    // The panel renders nothing while showDebug is off, so don't run the
    // readout (and its state updates) for a hidden overlay.
    if (!showDebug) {
      return;
    }
    // Polled in wall time rather than per frame: the readout has nothing to say
    // between ticks.
    const readout = window.setInterval(() => {
      setDebug(getDebug());
      setRemoteLink(describeRemoteLink?.());
    }, READOUT_INTERVAL_MS);
    return () => window.clearInterval(readout);
  }, [getDebug, describeRemoteLink, showDebug]);

  // Asked for only while the panel is shown, and once: a model does not change.
  const [deviceModel, setDeviceModel] = useState<string>();
  useEffect(() => {
    if (!showDebug) {
      return;
    }
    let cancelled = false;
    void readDeviceModel().then((model) => {
      if (!cancelled) {
        setDeviceModel(model);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [showDebug]);

  // Shrinks the type until every panel is on screen. Written to the DOM rather
  // than held in state, so a fit costs no extra render. Growing back needs a
  // remeasure from the top, so it happens only when the room or the panel set
  // changes; every other render pays one overflow read.
  const container = useRef<HTMLDivElement>(null);
  const fitted = useRef({ key: "", size: FONT_SIZE_MAX_PX });
  const fitKey = `${viewportSize.width}x${viewportSize.height}:${operationProfile !== undefined}`;
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) {
      return;
    }
    let size =
      fitted.current.key === fitKey ? fitted.current.size : FONT_SIZE_MAX_PX;
    element.style.fontSize = `${size}px`;
    while (size > FONT_SIZE_MIN_PX && overflows(element)) {
      size = Math.max(FONT_SIZE_MIN_PX, size - FONT_SIZE_STEP_PX);
      element.style.fontSize = `${size}px`;
    }
    fitted.current = { key: fitKey, size };
  });

  if (!showDebug) {
    return null;
  }

  const kind = deviceKind(navigator.userAgent, navigator.maxTouchPoints);
  const videoLabel = videoSize
    ? `${videoSize.width}x${videoSize.height}`
    : "unknown";

  return (
    // Wraps, so the other panels sit beside the readout in landscape, where
    // there is no height for them below, and under it in portrait.
    <div
      ref={container}
      className="pointer-events-none absolute bottom-[max(0.5rem,env(safe-area-inset-bottom))] left-4 right-4 top-[max(3.5rem,calc(env(safe-area-inset-top)+2.75rem))] z-20 flex flex-wrap content-start items-start gap-2"
    >
      <div className={PANEL_CLASS}>
        <div className="mb-1 font-semibold tracking-[0.2em] text-white/60">
          DEBUG
        </div>
        <Row label="browser" value={browserName(navigator.userAgent)} />
        <Row
          label="device"
          value={deviceModel ? `${kind} · ${deviceModel}` : kind}
        />
        <Row label="graph capture" value={captureSupport(backendProbe)} />
        {backendProbe?.runtimeVersion && (
          <Row
            label="runtime"
            value={`${RUNTIME_NAME} ${backendProbe.runtimeVersion}`}
          />
        )}
        {backendProbe && (
          <Row
            label="ort wasm"
            value={`${backendProbe.threads}T · ${
              backendProbe.crossOriginIsolated ? "isolated" : "not isolated"
            }`}
          />
        )}
        {backendProbe?.sessionError && (
          <div className="mt-1 border-t border-white/10 pt-1">
            <div className="text-white/50">wgpu session error</div>
            <div className="break-words text-hud-amber">
              {backendProbe.sessionError}
            </div>
          </div>
        )}
        {backendProbe?.graphCaptureError && (
          <div className="mt-1 border-t border-white/10 pt-1">
            <div className="text-white/50">graph capture error</div>
            <div className="break-words text-hud-amber">
              {backendProbe.graphCaptureError}
            </div>
          </div>
        )}
        <Row label="round-trip" value={ms(debug.roundTripMs)} />
        <Row label="interval" value={ms(debug.scanIntervalMs)} />
        <Row label="throttle" value={throttleInference ? "on" : "off"} />
        <Row
          label="scene gate"
          value={
            sceneChangeGate
              ? `Δ${debug.sceneDelta.toFixed(1)} · ${debug.scanSkips} held`
              : "off"
          }
        />
        {sceneChangeGate && <Row label="gate scans" value={gateScans(debug)} />}
        <Row label="view" value={debug.view} />
        <Row
          label="pacing"
          value={`${ms(debug.pacingDelayMs)} · ${debug.pacingRule}`}
        />
        {remoteLink !== undefined && <Row label="remote" value={remoteLink} />}
        <Row label="capture" value={ms(debug.captureMs)} />
        {debug.captureFailures > 0 && (
          <Row label="capture retries" value={`${debug.captureFailures}`} />
        )}
        <Row label="preprocess" value={ms(debug.preprocessMs)} />
        <Row label="inference" value={ms(debug.inferenceMs)} />
        <Row label="decode" value={ms(debug.decodeMs)} />
        <Row label="overhead" value={ms(debug.overheadMs)} />
        <Row
          label="detections"
          value={`${debug.shownCount} / ${debug.filteredCount} / ${debug.rawCount}`}
        />
        <Row
          label="viewport"
          value={`${viewportSize.width}x${viewportSize.height}`}
        />
        <Row label="video" value={videoLabel} />
        <Row label="dpr" value={`${window.devicePixelRatio}`} />
        {profileOperations && !operationProfile && (
          <Row label="operations" value="timing" />
        )}
      </div>
      <ModelPanel
        model={model}
        loadedClasses={loadedClasses}
        modelProgress={modelProgress}
        backendProbe={backendProbe}
      />
      {operationProfile && <OperationsPanel profile={operationProfile} />}
    </div>
  );
};
