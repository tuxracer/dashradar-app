import type { UploadFailure } from "@/lib/roboflowUpload";

/** The two views of what is on Roboflow: this device's log, or the project. */
export type LogTab = "log" | "project";

/** The tabs in the order they sit, with the word on each. */
export const LOG_TABS: readonly { tab: LogTab; label: string }[] = [
  { tab: "log", label: "THIS PHONE" },
  { tab: "project", label: "PROJECT" },
];

/**
 * How long a page of the project may take before the screen says it is
 * reading, in milliseconds. Under it, a notice would only flash.
 */
export const PROJECT_LOADING_DELAY_MS = 1_000;

/** What the screen reads for each way a listing can fail. */
export const PROJECT_FAILURE_TEXT: Record<UploadFailure, string> = {
  offline: "NO CONNECTION",
  busy: "ROBOFLOW IS BUSY",
  unauthorized: "KEY REFUSED",
  "not-found": "NO SUCH PROJECT",
  rejected: "COULD NOT READ THE PROJECT",
};

/** Tiles of each page that get their own entrance delay; the rest arrive with the last. */
export const PROJECT_STAGGER_TILES = 12;

/**
 * What the opened image says about each address it tried for its picture and
 * could not show: the request went through, the browser refused or could not
 * reach it, or there was no address to try.
 */
export const PROBE_LOADED_TEXT = "LOADS, BUT NOT AS A PICTURE";
export const PROBE_BLOCKED_TEXT = "BLOCKED OR UNREACHABLE";
export const NO_ADDRESS_TEXT = "ROBOFLOW GAVE NO PICTURE ADDRESS";

/** What a project image is asked before it is deleted. */
export const PROJECT_DELETE_CONFIRM_MESSAGE =
  "Delete this image from Roboflow?";

/**
 * Said when Roboflow keeps the label an image already had. Replacing one takes
 * uploading the picture again, which needs a copy this device does not hold.
 */
export const ALREADY_LABELED_TEXT = "ALREADY LABELED";

/** What is asked before every marked image is deleted, given how many. */
export const markedConfirmMessage = (count: number): string =>
  `Delete ${count} ${count === 1 ? "image" : "images"} from Roboflow?`;

/** Said when a batch stopped part way, so some marked images remain. */
export const SOME_DELETED_TEXT = "SOME NOT DELETED";

/**
 * Tiles drawn at a time. The whole project is listed up front, but a thousand
 * tiles at once is a thousand pictures to fetch.
 */
export const PROJECT_SHOWN_STEP = 60;

/** The order the sheet is in, by when Roboflow took each image. */
export type ProjectOrder = "newest" | "oldest";

/** The word on the order button for each order. */
export const PROJECT_ORDER_TEXT: Record<ProjectOrder, string> = {
  newest: "NEWEST",
  oldest: "OLDEST",
};
