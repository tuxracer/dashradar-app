import type { ViewMode, ZoomMode } from "@/context/SettingsContext";

/** Confirmation prompt shown before the Reset app data row wipes the install. */
export const RESET_CONFIRM_MESSAGE = "Erase all app data and reload?";

/**
 * Segments of the Zoom row's mode picker, in display order. Labels are the
 * on-glass text; each maps to the ZoomMode it selects.
 */
export const ZOOM_MODE_OPTIONS: readonly {
  mode: ZoomMode;
  label: string;
}[] = [
  { mode: "1x", label: "1X" },
  { mode: "2x", label: "2X" },
  { mode: "range", label: "LONG" },
];

/** Segments of the HUD mode row's picker, in display order. */
export const VIEW_MODE_OPTIONS: readonly {
  mode: ViewMode;
  label: string;
}[] = [
  { mode: "radar", label: "ALERT" },
  { mode: "scene", label: "3D" },
  { mode: "voting", label: "VOTING" },
];

/**
 * Gap between one revealed row's entrance and the next, matching the model
 * screen's list. Flipping the master switch drops a dozen rows onto the screen
 * at once, and the stagger is what says they arrived rather than were always
 * there.
 */
export const ROW_ENTER_STAGGER_MS = 45;

/**
 * The developer rows by what they are for, in the order the screen lists them.
 * Each entry is a row's key. A row named in no group still shows, under
 * UNGROUPED_TITLE, so forgetting to place one cannot hide it.
 */
export const DEVELOPER_GROUPS: readonly {
  title: string;
  keys: readonly string[];
}[] = [
  {
    title: "DETECTION",
    keys: [
      "model",
      "confidenceThreshold",
      "zoomMode",
      "sweepScan",
      "sceneChangeGate",
      "throttleInference",
    ],
  },
  {
    title: "ON THE GLASS",
    keys: [
      "viewMode",
      "detectionView",
      "cameraPreview",
      "rawConfidence",
      "sceneFov",
    ],
  },
  {
    title: "TRAINING DATA",
    keys: [
      "saveDetections",
      "tapToSaveFrame",
      "roboflowUpload",
      "roboflowTarget",
    ],
  },
  {
    title: "STATUS BAR",
    keys: [
      "zoomIndicator",
      "roundTripIndicator",
      "scanIntervalIndicator",
      "resolutionIndicator",
    ],
  },
  {
    title: "DIAGNOSTICS",
    keys: [
      "showDebug",
      "profileOperations",
      "consoleDiagnostics",
      "videoFile",
      "reset",
    ],
  },
];

/** The heading over any row that no group names. */
export const UNGROUPED_TITLE = "OTHER";
