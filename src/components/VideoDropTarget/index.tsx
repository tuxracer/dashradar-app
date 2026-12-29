import { useEffect, useRef } from "react";
import { useVideoSource } from "@/context/VideoSourceContext";
import { videoFileDrops } from "@/lib/videoFileDrop";

/**
 * Renders nothing; subscribes the window to video files dropped onto the app,
 * each of which becomes the feed in place of the camera. Beside RadarScreen
 * rather than inside it, which returns early for the intro and error screens,
 * and dropping a clip on those is how a machine with no camera gets a session.
 * Not a developer option: the status bar's VIDEO pill is the way back.
 */
export const VideoDropTarget = () => {
  const { setVideoFile } = useVideoSource();

  // Subscribed once per mount with the setter read through a ref, so a parent
  // render cannot detach the listeners: a drop landing in that gap would
  // navigate the browser to the file.
  const latest = useRef(setVideoFile);
  useEffect(() => {
    latest.current = setVideoFile;
  });

  useEffect(() => {
    const subscription = videoFileDrops(window).subscribe((file) => {
      latest.current(file);
    });
    return () => {
      subscription.unsubscribe();
    };
  }, []);

  return null;
};
