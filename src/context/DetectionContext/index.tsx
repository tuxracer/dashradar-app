import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";
import { useSampleUpload } from "@/context/SampleUploadContext";
import { useSettings } from "@/context/SettingsContext";
import { createDetectionEngine } from "@/lib/detectionEngine";
import type { DetectionWorkerLike } from "@/lib/detectionEngine";
import { reportableModelName, resolveModels } from "@/lib/detectionModels";
import { createDetectionWorker } from "@/lib/detectionWorker";
import { createFrameCodec } from "@/lib/remoteFrameCodec";
import { createRemoteClient } from "@/lib/remoteLink";
import { loadPairing } from "@/lib/remotePairing";
import { createRemoteWorker } from "@/lib/remoteWorker";
import { sweepViews } from "@/lib/scanPlanner";
import { createDetectionSaver, encodeVideoFrame } from "@/lib/detectionSaver";
import { createDetectionTelemetry } from "@/lib/detectionTelemetry";
import type { DetectionContextValue } from "./types";

export * from "./consts";
export * from "./types";

const DetectionContext = createContext<DetectionContextValue | undefined>(
  undefined,
);

export const useDetection = (): DetectionContextValue => {
  const value = useContext(DetectionContext);
  if (!value) {
    throw new Error("useDetection must be used within a DetectionProvider");
  }
  return value;
};

type DetectionProviderProps = {
  children: ReactNode;
  /**
   * Hold the weights back until the first `allowModelLoad()`. The GPU probe goes
   * out immediately either way, so an unsupported device is still turned away.
   */
  deferModelLoad?: boolean;
  /** Test seam: defaults to the real detection worker. */
  createWorker?: () => DetectionWorkerLike;
};

/**
 * Thin React adapter over the detection engine, which owns the worker lifecycle
 * and the frame pump. This creates the engine, mirrors its snapshots through
 * useSyncExternalStore, and pushes in the world state it derives running from.
 * Nothing here pumps frames or holds pump state.
 */
export const DetectionProvider = ({
  children,
  deferModelLoad = false,
  createWorker = createDetectionWorker,
}: DetectionProviderProps) => {
  const {
    detectionImage,
    throttleInference,
    sceneChangeGate,
    sweepScan,
    secondLook,
    confidenceThreshold,
    consoleDiagnostics,
    saveDetections,
    saveRejectedLooks,
    profileOperations,
    modelIds,
    settingsOpen,
    viewMode,
    voting,
    developerOptions,
    remoteVideo,
  } = useSettings();
  // Pinned at mount, not tracked: a model change applies by reloading the page,
  // so a selection changed underneath a live session must not reach it. The pin
  // also covers the engine's periodic worker recycle.
  const [activeModel] = useState(() => resolveModels(modelIds)[0]);
  // The analytics sink for this page load, owning every once-per-load gate and
  // the scanning clock. Creating it has no side effects, so a discarded
  // StrictMode duplicate costs nothing; the engine is inert until activated.
  const [telemetry] = useState(() => createDetectionTelemetry(activeModel));
  // Stable for the provider's life, so the saver can hold it from creation.
  const upload = useSampleUpload();
  const acceptUpload = upload?.accept;
  // Voting has nothing to ask about without frames, so it takes them whether
  // or not Save detections is on. Only with somewhere to send
  // them, or every detection would land in the downloads folder unasked.
  const savingDetections =
    saveDetections || (voting && (upload?.active ?? false));
  const [detectionSaver] = useState(() =>
    createDetectionSaver({ upload: acceptUpload }),
  );
  // The paired computer, if a pairing link was accepted. Pinned at mount like
  // the model: pairing and unpairing both apply by reloading the page.
  const [remoteClient] = useState(() => {
    const pairing = loadPairing();
    return pairing
      ? createRemoteClient({ pairing, model: activeModel })
      : undefined;
  });
  // Remote scanning sends camera frames off the device, so it is a developer
  // option. Leaving the room is what enforces that: with the options off there
  // is no host, and every frame is scanned here.
  useEffect(() => {
    if (!remoteClient || !developerOptions) {
      return;
    }
    return remoteClient.connect();
  }, [remoteClient, developerOptions]);
  useEffect(() => {
    remoteClient?.setVideoMode(remoteVideo);
  }, [remoteClient, remoteVideo]);
  // One codec for every worker the engine spawns across its recycles.
  const [codec] = useState(() =>
    remoteClient ? createFrameCodec() : undefined,
  );
  const [engine] = useState(() => {
    // Read here and never again: the download has to be withheld before the
    // first worker exists, which is earlier than any effect runs.
    return createDetectionEngine({
      model: activeModel,
      createWorker:
        remoteClient && codec
          ? () =>
              createRemoteWorker({
                local: createWorker(),
                client: remoteClient,
                codec,
              })
          : createWorker,
      telemetry,
      detectionSaver,
      deferModelLoad,
      // Pinned at mount like the model: a worker can only be told at load.
      profileOperations,
    });
  });

  // StrictMode runs this effect, its cleanup, and the effect again; activate
  // resets published state so the pair behaves like a fresh mount.
  useEffect(() => {
    engine.activate();
    return () => {
      engine.deactivate();
    };
  }, [engine]);

  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot);

  // Read per capture.
  useEffect(() => {
    engine.updateSettings({
      includeContact: detectionImage,
      saveDetections: savingDetections,
      saveRejectedLooks,
      throttled: throttleInference,
      sceneGate: sceneChangeGate,
      sweep: sweepScan,
      secondLook,
      confidenceThreshold,
      consoleDiagnostics,
    });
  }, [
    engine,
    detectionImage,
    throttleInference,
    sceneChangeGate,
    sweepScan,
    secondLook,
    confidenceThreshold,
    consoleDiagnostics,
    savingDetections,
    saveRejectedLooks,
  ]);

  // The settings panel is a same-page overlay, so nothing else reports it. The
  // engine pauses behind it rather than burning battery on unseen results.
  useEffect(() => {
    engine.setInputs({ settingsOpen });
  }, [engine, settingsOpen]);

  // Derived here so the engine never learns that the detection view outranks the
  // radar/scene choice, only which of the three is drawing. Changes no behavior
  // and is carried purely so a crash report can name it.
  useEffect(() => {
    engine.setInputs({
      activeView: viewMode,
    });
  }, [engine, viewMode]);

  // Without this the pump would keep running inference in the background until
  // the OS froze the tab.
  useEffect(() => {
    const update = () => {
      engine.setInputs({ visible: document.visibilityState !== "hidden" });
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
    };
  }, [engine]);

  // Neither listener alone covers how a drive ends: pagehide catches a
  // navigation or reload, hidden catches the far more common phone backgrounded
  // or locked. The sink drains its clock per report, so they cannot double-count.
  useEffect(() => {
    const reportScanSession = () => {
      telemetry.reportScanSession();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        reportScanSession();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", reportScanSession);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", reportScanSession);
    };
  }, [telemetry]);

  // The element the engine captures from, kept so a frame saved by hand comes
  // off the same feed the detector is reading.
  const videoRef = useRef<HTMLVideoElement>(undefined);
  const attachVideo = useCallback(
    (video: HTMLVideoElement) => {
      videoRef.current = video;
      codec?.setVideo(video);
      // Video mode sends the camera's own stream. A clip playing from a file
      // has none, and its frames go as pictures.
      remoteClient?.setStream(
        video.srcObject instanceof MediaStream ? video.srcObject : undefined,
      );
      engine.setInputs({ video });
    },
    [engine, codec, remoteClient],
  );
  const detachVideo = useCallback(() => {
    videoRef.current = undefined;
    codec?.setVideo(undefined);
    remoteClient?.setStream(undefined);
    engine.setInputs({ video: undefined });
  }, [engine, codec, remoteClient]);

  const saveCurrentFrame = useCallback(async () => {
    const video = videoRef.current;
    if (!video) {
      return false;
    }
    const image = await encodeVideoFrame(video);
    if (!image) {
      return false;
    }
    detectionSaver.saveNow(
      {
        trigger: "manual",
        image,
        confidenceThreshold,
        model: reportableModelName(activeModel),
        // None on purpose: the frame is saved because the detector missed
        // something, and a later scan's boxes would describe a different frame.
        detections: [],
      },
      // Every square of the sweep at once, from this one frame: what the tap
      // was for may be in a square the detector is not on right now.
      sweepScan
        ? sweepViews({
            width: video.videoWidth,
            height: video.videoHeight,
          }).map(({ center }) => center)
        : undefined,
    );
    return true;
  }, [detectionSaver, confidenceThreshold, activeModel, sweepScan]);

  // Gated here rather than in the consumer, so turning the setting off drops the
  // card already on screen the same instant it stops new cutouts, and every
  // consumer sees one answer.
  const shownContact = detectionImage ? snapshot.contact : undefined;

  const value = useMemo(
    () => ({
      ...snapshot,
      contact: shownContact,
      getDebugSnapshot: engine.getDebugSnapshot,
      subscribeModelFrame: engine.subscribeModelFrame,
      allowModelLoad: engine.allowModelLoad,
      activeModel,
      remotePaired: remoteClient !== undefined && developerOptions,
      remoteLink: remoteClient,
      attachVideo,
      detachVideo,
      saveCurrentFrame,
    }),
    [
      snapshot,
      shownContact,
      engine,
      activeModel,
      remoteClient,
      developerOptions,
      attachVideo,
      detachVideo,
      saveCurrentFrame,
    ],
  );

  return (
    <DetectionContext.Provider value={value}>
      {children}
    </DetectionContext.Provider>
  );
};
