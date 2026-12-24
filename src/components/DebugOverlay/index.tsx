import { useEffect, useState } from "react";
import { useSettings } from "@/context/SettingsContext";
import type { DebugSnapshot, ModelProgress } from "@/context/DetectionContext";
import type { Size } from "@/lib/detection";
import { browserName, deviceKind, readDeviceModel } from "@/lib/deviceInfo";
import type { OperationProfile } from "@/lib/operationProfile";
import type { BackendProbe } from "@/workers/detection/types";
import {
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
  /** Latest per-frame diagnostics; polled on the readout tick. */
  getDebug: () => DebugSnapshot;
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

/** Milliseconds to one decimal place, e.g. "5.6 ms". */
const ms = (value: number): string => `${value.toFixed(1)} ms`;

/** The panel chrome both the readout and the operations list sit in. */
const PANEL_CLASS =
  "min-w-40 rounded-lg border border-white/15 bg-black/70 px-3 py-2 font-mono text-[11px] leading-relaxed text-white/85 backdrop-blur-sm";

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
  <div className="flex justify-between gap-4">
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
  getDebug,
  videoSize,
  viewportSize,
}: DebugOverlayProps) => {
  const {
    showDebug,
    throttleInference,
    sceneChangeGate,
    zoomMode,
    profileOperations,
  } = useSettings();

  const [debug, setDebug] = useState<DebugSnapshot>(getDebug);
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
    }, READOUT_INTERVAL_MS);
    return () => window.clearInterval(readout);
  }, [getDebug, showDebug]);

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

  if (!showDebug) {
    return null;
  }

  const kind = deviceKind(navigator.userAgent, navigator.maxTouchPoints);
  const modelPercent =
    modelProgress.totalBytes > 0
      ? `${Math.round((modelProgress.loadedBytes / modelProgress.totalBytes) * 100)}%`
      : "done";
  const videoLabel = videoSize
    ? `${videoSize.width}x${videoSize.height}`
    : "unknown";

  return (
    // Wraps, so the operations list sits beside the readout in landscape, where
    // there is no height for it below, and under it in portrait.
    <div className="pointer-events-none absolute left-4 right-4 top-[max(3.5rem,calc(env(safe-area-inset-top)+2.75rem))] z-20 flex flex-wrap items-start gap-2">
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
        <Row label="zoom" value={`${zoomMode} · ${debug.zoom}x`} />
        <Row
          label="pacing"
          value={`${ms(debug.pacingDelayMs)} · ${debug.pacingRule}`}
        />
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
        <Row label="model" value={modelPercent} />
        <Row label="weights" value={modelFile(backendProbe)} />
        {profileOperations && !operationProfile && (
          <Row label="operations" value="timing" />
        )}
      </div>
      {operationProfile && <OperationsPanel profile={operationProfile} />}
    </div>
  );
};
