import type { ViewMode } from "@/context/SettingsContext";

/** Confirmation prompt shown before the Reset app data row wipes the install. */
export const RESET_CONFIRM_MESSAGE = "Erase all app data and reload?";

/** Confirmation prompt shown before the collection count is zeroed. */
export const RESTART_COLLECTION_MESSAGE = "Start the count over from zero?";

/** Segments of the HUD mode row's picker, in display order. */
export const VIEW_MODE_OPTIONS: readonly {
  mode: ViewMode;
  label: string;
}[] = [
  { mode: "radar", label: "ALERT" },
  { mode: "scene", label: "3D" },
  { mode: "detection", label: "FEED" },
  { mode: "model", label: "MODEL" },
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
      "sweepScan",
      "secondLook",
      "fourKStream",
      "sceneChangeGate",
      "throttleInference",
      "remoteScan",
    ],
  },
  {
    title: "ON THE GLASS",
    keys: [
      "viewMode",
      "showSecondLook",
      "cameraPreview",
      "rawConfidence",
      "sceneFov",
    ],
  },
  {
    title: "TRAINING DATA",
    keys: [
      "saveDetections",
      "saveRejectedLooks",
      "tapToSaveFrame",
      "tapSaveUnasked",
      "roboflowUpload",
      "voting",
      "roboflowTarget",
      "collectionGoal",
    ],
  },
  {
    title: "STATUS BAR",
    keys: [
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
