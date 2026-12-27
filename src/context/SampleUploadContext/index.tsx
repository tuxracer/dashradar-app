import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";
import { useSettings } from "@/context/SettingsContext";
import {
  createIndexedDbSampleStore,
  createIndexedDbUploadLog,
  createRoboflowUploader,
  resolveRoboflowTarget,
} from "@/lib/roboflowUpload";
import type {
  RoboflowUploader,
  UploadSnapshot,
  Verdict,
} from "@/lib/roboflowUpload";

/** What useSampleUpload() exposes: the uploader's snapshot plus its actions. */
export type SampleUploadContextValue = UploadSnapshot & {
  /** Whether uploads are switched on and fully configured. */
  active: boolean;
  resolveVerdict: (verdict: Verdict) => void;
  /** Offered to the detection saver, which downloads whatever it declines. */
  accept: RoboflowUploader["accept"];
  readLog: RoboflowUploader["readLog"];
  readOriginal: RoboflowUploader["readOriginal"];
  readProject: RoboflowUploader["readProject"];
  readProjectImage: RoboflowUploader["readProjectImage"];
  findLogged: RoboflowUploader["findLogged"];
  countMissing: RoboflowUploader["countMissing"];
  copyLog: RoboflowUploader["copyLog"];
  labelProjectImage: RoboflowUploader["labelProjectImage"];
  removeProjectImage: RoboflowUploader["removeProjectImage"];
  removeProjectImages: RoboflowUploader["removeProjectImages"];
  rateLogged: RoboflowUploader["rate"];
  annotateLogged: RoboflowUploader["annotate"];
  deleteLogged: RoboflowUploader["remove"];
};

const SampleUploadContext = createContext<SampleUploadContextValue | undefined>(
  undefined,
);

/**
 * The Roboflow upload state, or undefined outside a SampleUploadProvider, where
 * saved frames are simply downloaded.
 */
export const useSampleUpload = (): SampleUploadContextValue | undefined =>
  useContext(SampleUploadContext);

type SampleUploadProviderProps = {
  children: ReactNode;
  /** Test seam: defaults to an uploader over the IndexedDB queue. */
  createUploader?: () => RoboflowUploader;
};

const createDefaultUploader = () =>
  createRoboflowUploader({
    store: createIndexedDbSampleStore(),
    log: createIndexedDbUploadLog(),
  });

/**
 * Thin React adapter over the Roboflow uploader: mirrors its snapshot and
 * pushes in the target the developer settings describe. The settings are
 * already gated, so switching developer options off switches uploads off.
 */
export const SampleUploadProvider = ({
  children,
  createUploader = createDefaultUploader,
}: SampleUploadProviderProps) => {
  const {
    roboflowUpload,
    roboflowProject,
    roboflowApiKey,
    viewMode,
    detectionView,
    modelView,
  } = useSettings();
  const [uploader] = useState(createUploader);
  const snapshot = useSyncExternalStore(
    uploader.subscribe,
    uploader.getSnapshot,
  );
  const target = useMemo(
    () =>
      resolveRoboflowTarget({
        enabled: roboflowUpload,
        project: roboflowProject,
        apiKey: roboflowApiKey,
      }),
    [roboflowUpload, roboflowProject, roboflowApiKey],
  );

  useEffect(() => {
    uploader.setTarget(target);
    return () => {
      uploader.setTarget(undefined);
    };
  }, [uploader, target]);

  // Questions belong to the voting view alone, and the detection and model
  // views outrank it on the glass.
  const asking = viewMode === "voting" && !detectionView && !modelView;
  useEffect(() => {
    uploader.setAsking(asking);
  }, [uploader, asking]);

  // A connection coming back is the one event that says a retry is worth it.
  useEffect(() => {
    window.addEventListener("online", uploader.flush);
    return () => {
      window.removeEventListener("online", uploader.flush);
    };
  }, [uploader]);

  const value = useMemo(
    () => ({
      ...snapshot,
      active: target !== undefined,
      resolveVerdict: uploader.resolve,
      accept: uploader.accept,
      readLog: uploader.readLog,
      readOriginal: uploader.readOriginal,
      readProject: uploader.readProject,
      readProjectImage: uploader.readProjectImage,
      findLogged: uploader.findLogged,
      countMissing: uploader.countMissing,
      copyLog: uploader.copyLog,
      labelProjectImage: uploader.labelProjectImage,
      removeProjectImage: uploader.removeProjectImage,
      removeProjectImages: uploader.removeProjectImages,
      rateLogged: uploader.rate,
      annotateLogged: uploader.annotate,
      deleteLogged: uploader.remove,
    }),
    [snapshot, target, uploader],
  );
  return (
    <SampleUploadContext.Provider value={value}>
      {children}
    </SampleUploadContext.Provider>
  );
};
