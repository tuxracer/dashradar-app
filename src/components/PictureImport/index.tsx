import { useEffect, useRef, useState } from "react";
import { BoxEditor } from "@/components/BoxEditor";
import { useSampleUpload } from "@/context/SampleUploadContext";
import { useSettings } from "@/context/SettingsContext";
import { resolveModels } from "@/lib/detectionModels";
import { scanPicture } from "@/lib/pictureScan";
import { importSquares } from "@/lib/roboflowUpload";
import type { UploadFailure } from "@/lib/roboflowUpload";
import type { NormalizedBox } from "@/types";
import {
  IMPORT_FAILURE_HINT,
  IMPORT_HINT,
  IMPORT_SCANNING_TEXT,
} from "./consts";

export * from "./consts";

const squareOutlines = (
  boxes: readonly NormalizedBox[],
  shape: { width: number; height: number },
) => importSquares(boxes, shape).map(({ outline }) => outline);

type PictureImportProps = {
  /** The picture to add, from a drop or the phone's own picker. */
  file: File;
  /** Called once it has uploaded, or was cancelled. */
  onClose: () => void;
  /** Test seam: defaults to running the selected model over the picture. */
  scan?: typeof scanPicture;
};

/**
 * The drawing screen over a picture that did not come from the camera, for
 * adding something found elsewhere to the Roboflow project. It outlines the
 * square that will be sent, since a picture goes up cut the way a camera frame
 * is. Upload sends it and closes; a failure stays open to be tried again.
 *
 * The detector reads the picture first, and whatever it finds is drawn
 * already, to be moved, resized or deleted like any other box. Every box left
 * is sent as a patrol vehicle, so one the detector got wrong has to be
 * deleted here.
 */
export const PictureImport = ({
  file,
  onClose,
  scan = scanPicture,
}: PictureImportProps) => {
  const addPicture = useSampleUpload()?.addPicture;
  const { modelIds, confidenceThreshold } = useSettings();
  // What the detector found, once it has answered or been skipped. The
  // editor reads its starting boxes once, so it waits for this.
  const [found, setFound] = useState<readonly NormalizedBox[]>();
  // Read once per picture: a settings change mid-scan must not start another.
  const scanWith = useRef({ modelIds, confidenceThreshold, scan });
  const scanning = useRef<AbortController>(undefined);
  const [url, setUrl] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<UploadFailure>();

  // Read as a data URL, which unlike an object URL has nothing to release.
  useEffect(() => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
    return () => {
      reader.onload = null;
      reader.abort();
    };
  }, [file]);

  useEffect(() => {
    const abort = new AbortController();
    scanning.current = abort;
    const { current } = scanWith;
    void current
      .scan(file, {
        model: resolveModels(current.modelIds)[0],
        confidenceThreshold: current.confidenceThreshold,
        signal: abort.signal,
      })
      .then((boxes) => {
        if (!abort.signal.aborted) {
          setFound(boxes);
        }
      });
    return () => {
      abort.abort();
    };
  }, [file]);

  const save = async (boxes: readonly NormalizedBox[]) => {
    if (!addPicture) {
      setFailure("rejected");
      return;
    }
    setSaving(true);
    const outcome = await addPicture(file, boxes);
    setSaving(false);
    if (outcome === "rated" || outcome === "requeued") {
      onClose();
    } else {
      setFailure(outcome);
    }
  };
  return (
    // Above every other full-screen layer, the upload log included.
    <div data-testid="picture-import" className="fixed inset-0 z-[60]">
      {!found && (
        <div className="fixed inset-0 z-20 flex animate-swap-in flex-col items-center justify-center gap-8 bg-surface motion-reduce:animate-none">
          <span
            data-testid="picture-import-scanning"
            className="text-2xl font-bold tracking-[0.2em] text-hud-amber"
          >
            {IMPORT_SCANNING_TEXT}
          </span>
          <div className="flex gap-3">
            <button
              type="button"
              data-testid="picture-import-cancel"
              onClick={onClose}
              className="min-h-14 rounded-xl border border-white/25 px-6 text-base font-bold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
            >
              CANCEL
            </button>
            <button
              type="button"
              data-testid="picture-import-skip"
              onClick={() => {
                // Ends the scan's worker instead of leaving it to finish unseen.
                scanning.current?.abort();
                setFound([]);
              }}
              className="min-h-14 rounded-xl border border-white/25 px-6 text-base font-bold tracking-[0.12em] text-white/90 transition active:scale-[0.97] motion-reduce:transition-none"
            >
              DRAW BY HAND
            </button>
          </div>
        </div>
      )}
      {found && (
        <BoxEditor
          src={url}
          initial={found}
          guides={squareOutlines}
          hint={failure ? IMPORT_FAILURE_HINT[failure] : IMPORT_HINT}
          saveLabel="UPLOAD"
          saving={saving}
          onSave={(boxes) => {
            void save(boxes);
          }}
          onCancel={onClose}
        />
      )}
    </div>
  );
};
