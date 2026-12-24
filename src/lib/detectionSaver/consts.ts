/**
 * Shortest gap between two saved detections. Scans land about a second apart,
 * so without it one vehicle held in view saves a run of near-identical frames,
 * which adds little to a training set and floods the downloads folder.
 */
export const DETECTION_SAVE_MIN_INTERVAL_MS = 3_000;

/** Prefix of every saved file, so a downloads folder sorts them together. */
export const SAVED_FILE_PREFIX = "dashradar";

/**
 * How long a download's object URL is kept before being revoked. Revoking on
 * the same tick as the click cancels the download in some browsers.
 */
export const DOWNLOAD_URL_LIFETIME_MS = 10_000;
