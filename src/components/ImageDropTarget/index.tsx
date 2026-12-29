import { useEffect, useRef, useState } from "react";
import { PictureImport } from "@/components/PictureImport";
import { useSampleUpload } from "@/context/SampleUploadContext";
import { imageFileDrops } from "@/lib/videoFileDrop";

/**
 * Takes a picture dropped anywhere on the app and opens the drawing screen
 * over it. Taken whenever a Roboflow project and API key are set, with no
 * switch of its own. A picture dropped while one is already open is ignored,
 * so a drawing in progress is not lost.
 */
export const ImageDropTarget = () => {
  const ready = useSampleUpload()?.addPicture !== undefined;
  const [dropped, setDropped] = useState<File>();

  // Read through a ref so the window stays subscribed across renders.
  const open = useRef(false);
  useEffect(() => {
    open.current = ready && !dropped;
  });

  useEffect(() => {
    const subscription = imageFileDrops(window).subscribe((file) => {
      if (!open.current) {
        return;
      }
      // Closed to a second drop at once, before the render that says so.
      open.current = false;
      setDropped(file);
    });
    return () => {
      subscription.unsubscribe();
    };
  }, []);

  return dropped && ready ? (
    <PictureImport
      file={dropped}
      onClose={() => {
        setDropped(undefined);
      }}
    />
  ) : null;
};
