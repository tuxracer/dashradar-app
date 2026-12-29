/** Host of Roboflow's project API, which accepts requests from a browser. */
export const ROBOFLOW_API_ORIGIN = "https://api.roboflow.com";

/** Host Roboflow serves a project's pictures from. */
export const ROBOFLOW_SOURCE_ORIGIN = "https://source.roboflow.com";

/**
 * What a project listing asks Roboflow for about each image. Named, because
 * the default set leaves out the name, the tags, and when it was added.
 */
export const PROJECT_IMAGE_FIELDS = [
  "id",
  "name",
  "created",
  "owner",
  "split",
  "tags",
  "annotations",
] as const;

/**
 * Images named in one delete request. A marked batch larger than this goes
 * out in several, so a failure part way loses the rest and not the lot.
 */
export const PROJECT_DELETE_BATCH = 50;

/** Images asked for per page of a project listing, the most Roboflow serves. */
export const PROJECT_PAGE_SIZE = 250;

/** The Roboflow batch every upload lands in, so a drive's frames sit together. */
export const ROBOFLOW_BATCH_NAME = "dashradar";

/** Tag on every upload, so the app's frames can be filtered from the rest. */
export const ROBOFLOW_SOURCE_TAG = "dashradar";

/**
 * Tag on a close-up cut from a hand-labeled frame, the way a second look
 * would have read it, so those can be told from whole frames.
 */
export const ROBOFLOW_LOOK_TAG = "look";

/**
 * Tag on a picture dropped onto the app instead of taken by the camera, and
 * the end of its file name, so those can be told from frames off the road.
 */
export const ROBOFLOW_IMPORT_TAG = "import";

/**
 * Least of a drawn box a close-up must show to carry it as a label. A sliver
 * at the edge would teach the model that a bumper is a patrol vehicle.
 */
export const LOOK_BOX_MIN_VISIBLE = 0.5;

/**
 * The class a box drawn by hand is given. Drawing is for the patrol vehicle
 * the detector missed, and this is the dataset's name for one.
 */
export const DRAWN_BOX_CLASS = "police";

/**
 * How long a detection waits for a thumbs up or down before it is taken as a
 * thumbs down. The question covers the meter for all of it, so it is kept to
 * what a glance and a tap need.
 */
export const VERDICT_OFFER_MS = 10_000;

/**
 * Most frames one verdict can cover. One vehicle held in view saves a frame
 * every few seconds, and each waiting frame is a JPEG held in memory.
 */
export const VERDICT_PENDING_MAX = 6;

/**
 * How much wider than the detected vehicle the picture beside the verdict
 * question is cut, so enough road shows to judge the detection by.
 */
export const OFFER_CUTOUT_SCALE = 1.6;

/**
 * Smallest square that picture is cut from, in frame pixels, so a distant
 * vehicle is not a few dozen pixels blown up to fill it.
 */
export const OFFER_CUTOUT_MIN_SIDE_PX = 192;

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

/**
 * IndexedDB database and object store holding the full picture of each logged
 * frame, keyed like the log. Apart from the log, so listing it never touches
 * them.
 */
export const UPLOAD_ORIGINALS_DB_NAME = "roboflow-upload-originals";
export const UPLOAD_ORIGINALS_STORE_NAME = "originals";

/** Most entries the upload log keeps; the oldest go first. */
export const UPLOAD_LOG_MAX = 1_000;

/**
 * Longest side of the picture the log keeps of each frame, in pixels. Sized
 * for a tile on the log's contact sheet; at this size a full log is tens of
 * megabytes, which is what the cap above is bounding.
 */
export const UPLOAD_LOG_THUMBNAIL_SIDE = 320;

/** JPEG quality of those pictures. They are for recognising a frame, not training. */
export const UPLOAD_LOG_THUMBNAIL_QUALITY = 0.7;
