/**
 * Shortest gap between two saved detections. Scans land about a second apart,
 * so without it one vehicle held in view saves a run of near-identical frames,
 * which adds little to a training set and floods the downloads folder.
 */
export const DETECTION_SAVE_MIN_INTERVAL_MS = 10_000;

/** Prefix of every saved file, so a downloads folder sorts them together. */
export const SAVED_FILE_PREFIX = "dashradar";

/** Shortest edge of a 4K frame, which is what marks a look as a 4K one. */
export const UHD_SHORT_EDGE_PX = 2_160;

/**
 * How long a download's object URL is kept before being revoked. Revoking on
 * the same tick as the click cancels the download in some browsers.
 */
export const DOWNLOAD_URL_LIFETIME_MS = 10_000;

/**
 * Identifier that opens the JPEG APP1 segment holding an XMP packet, as the XMP
 * specification fixes it, including the terminating NUL.
 */
export const XMP_SEGMENT_HEADER = "http://ns.adobe.com/xap/1.0/\0";

/**
 * Largest payload a JPEG segment can carry: its length field is two bytes and
 * counts itself.
 */
export const JPEG_SEGMENT_MAX_PAYLOAD_BYTES = 65_533;

/**
 * Namespace of the fields no standard defines: the detector's score per region
 * and the scan settings. Read with `exiftool -xmp:all`.
 */
export const DASHRADAR_XMP_NAMESPACE =
  "https://github.com/tuxracer/dashradar-app/ns/1.0/";

/**
 * Decimal places kept on a saved box edge or score. A millionth of a frame is
 * far below a pixel.
 */
export const XMP_NUMBER_DECIMALS = 6;
