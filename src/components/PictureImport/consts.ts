import type { UploadFailure } from "@/lib/roboflowUpload";

/** What the first step asks of a picture that is not square. */
export const IMPORT_FRAME_HINT =
  "Only the bright square is kept, the way the camera reads one square of its view. Tap or drag to move it.";

/**
 * How far a picture's shape may be from square and still skip that step, as a
 * fraction of its height.
 */
export const IMPORT_SQUARE_TOLERANCE = 0.01;

/** What the drawing screen over the kept square asks for. */
export const IMPORT_HINT =
  "Drag a box around each patrol vehicle. With no boxes it uploads as a picture with nothing to detect.";

/** What that screen says instead once an upload has failed. */
export const IMPORT_FAILURE_HINT: Record<UploadFailure, string> = {
  offline: "No connection to Roboflow. Try again.",
  busy: "Roboflow is busy. Try again.",
  unauthorized: "Roboflow refused the API key.",
  "not-found": "Roboflow has no such project.",
  rejected: "This picture could not be uploaded.",
};

/** What the screen reads while the detector looks the picture over first. */
export const IMPORT_SCANNING_TEXT = "LOOKING FOR VEHICLES";

/**
 * How long the wave takes to cross the picture before any scan has been
 * timed on this device. After the first, it runs for what the last one took.
 */
export const IMPORT_SCAN_FALLBACK_MS = 3_000;

/** localStorage key holding how long the last picture scan took, in ms. */
export const IMPORT_SCAN_MS_KEY = "pictureScanMs";

/** What the drawing screen says once the detector has boxed something. */
export const IMPORT_FOUND_HINT =
  "These are what the detector found. Fix or delete any that are wrong and draw what it missed. With no boxes it uploads as a picture with nothing to detect.";

/** What it says when the detector boxed nothing. */
export const IMPORT_NONE_HINT =
  "The detector found nothing. Drag a box around each patrol vehicle, or upload it empty as a picture with nothing to detect.";
