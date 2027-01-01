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
import type { NormalizedBox } from "@/types";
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
  /** Closes the question with nothing sent. */
  discardVerdict: RoboflowUploader["discard"];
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
  /**
   * Sends a picture dropped onto the app. Present whenever a project and key
   * are set, whether or not camera uploads are switched on.
   */
  addPicture?: (
    image: Blob,
    boxes: readonly NormalizedBox[],
  ) => ReturnType<RoboflowUploader["addPicture"]>;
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
    voting,
    tapSaveUnasked,
    collectionGoal,
    addCollected,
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

  const place = useMemo(
    () =>
      resolveRoboflowTarget({
        enabled: true,
        project: roboflowProject,
        apiKey: roboflowApiKey,
      }),
    [roboflowProject, roboflowApiKey],
  );

  // Counted as a frame lands and not as it is answered, so the count is what
  // Roboflow holds. Ahead of the target effect, whose drain can land a frame
  // an earlier launch left in the queue.
  const collecting = collectionGoal > 0;
  useEffect(() => {
    if (!collecting) {
      return;
    }
    let seen = uploader.getSnapshot().landed.correct;
    return uploader.subscribe(() => {
      const landed = uploader.getSnapshot().landed.correct;
      if (landed > seen) {
        addCollected(landed - seen);
      }
      seen = landed;
    });
  }, [uploader, collecting, addCollected]);

  useEffect(() => {
    uploader.setTarget(target);
    return () => {
      uploader.setTarget(undefined);
    };
  }, [uploader, target]);

  useEffect(() => {
    uploader.setAsking(voting && !tapSaveUnasked);
  }, [uploader, voting, tapSaveUnasked]);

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
      discardVerdict: uploader.discard,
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
      addPicture:
        place &&
        ((image: Blob, boxes: readonly NormalizedBox[]) =>
          uploader.addPicture(place, image, boxes)),
    }),
    [snapshot, target, place, uploader],
  );
  return (
    <SampleUploadContext.Provider value={value}>
      {children}
    </SampleUploadContext.Provider>
  );
};
