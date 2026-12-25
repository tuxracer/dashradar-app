/** Host of Roboflow's project API, which accepts requests from a browser. */
export const ROBOFLOW_API_ORIGIN = "https://api.roboflow.com";

/** The Roboflow batch every upload lands in, so a drive's frames sit together. */
export const ROBOFLOW_BATCH_NAME = "dashradar";

/** Tag on every upload, so the app's frames can be filtered from the rest. */
export const ROBOFLOW_SOURCE_TAG = "dashradar";

/**
 * How long a detection waits for a thumbs up or down before it uploads
 * unlabeled. Long enough to look at the road first and answer afterwards.
 */
export const VERDICT_OFFER_MS = 30_000;

/**
 * Most frames one verdict can cover. One vehicle held in view saves a frame
 * every few seconds, and each waiting frame is a JPEG held in memory.
 */
export const VERDICT_PENDING_MAX = 6;

/**
 * How long to wait before trying the queue again after a failure that may
 * clear by itself. Armed only while frames are waiting.
 */
export const UPLOAD_RETRY_DELAY_MS = 60_000;

/**
 * Most frames the queue holds. A drive with a refused key or no signal would
 * otherwise fill the phone's storage a frame every few seconds.
 */
export const UPLOAD_QUEUE_MAX = 200;

/** IndexedDB database and object store holding frames that have not uploaded. */
export const UPLOAD_QUEUE_DB_NAME = "roboflow-upload-queue";
export const UPLOAD_QUEUE_STORE_NAME = "samples";

/** IndexedDB database and object store holding the record of finished uploads. */
export const UPLOAD_LOG_DB_NAME = "roboflow-upload-log";
export const UPLOAD_LOG_STORE_NAME = "entries";

/** Most entries the upload log keeps; the oldest go first. */
export const UPLOAD_LOG_MAX = 1_000;
