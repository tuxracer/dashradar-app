import type { UploadFailure } from "@/lib/roboflowUpload";

/** What the drawing screen over a dropped picture asks for. */
export const IMPORT_HINT =
  "Drag a box around each patrol vehicle. Only the white square uploads.";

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
