/** Names this app's rooms apart from every other app on the public relays. */
export const REMOTE_APP_ID = "dashradar.app/remote-scan";

/** Phone to host: which model the phone wants its frames read with. */
export const HELLO_ACTION = "hello";

/** Host to phone: whether that model is loaded and taking frames. */
export const STATUS_ACTION = "status";

/** Phone to host and back: one frame out, its detections in reply. */
export const SCAN_ACTION = "scan";

/**
 * Longest a phone waits for a frame's answer before scanning it on its own GPU.
 * The detector reads nothing while it waits, so this has to stay near the time
 * a local scan takes, not near what a slow network could eventually deliver.
 */
export const REMOTE_SCAN_TIMEOUT_MS = 1_500;

/** The ways Trystero says a request failed, which is what a fallback reports. */
export const ACTION_ERROR_KINDS: readonly string[] = [
  "timeout",
  "disconnected",
  "aborted",
  "rejected",
];

/** A connection's stats report its round trip in seconds. */
export const MS_PER_SECOND = 1_000;

/** Connection attempts remembered for the details screen; the link retries all drive. */
export const ICE_ATTEMPTS_KEPT = 20;

/**
 * Names Chrome has used for the permission that lets a page reach devices on
 * the local network, newest first. A direct link on one Wi-Fi network is such
 * a connection, so a browser that withholds it leaves the link unable to form.
 */
export const LOCAL_NETWORK_PERMISSIONS: readonly string[] = [
  "local-network",
  "local-network-access",
];

/** An IPv4 address in one of the ranges reserved for private networks. */
export const PRIVATE_IPV4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/**
 * Where the permission request is aimed before the paired device's address is
 * known. Any private address raises the question; this one is the last in its
 * range, so the request is unlikely to reach a real device.
 */
export const LOCAL_NETWORK_PROBE_ADDRESS = "192.168.255.254";

/** Characters of the commit a phone reports as its build, as git abbreviates one. */
export const BUILD_LABEL_LENGTH = 7;

/** Phone to host: one piece of a frame too large to send whole. */
export const PIECE_ACTION = "piece";

/**
 * The most of a frame that goes in one message. Trystero sends a payload as a
 * single message only while it and its metadata fit in 16,384 bytes, and wraps
 * anything larger in a transfer that costs a round trip to open and more to
 * run. This leaves room for the metadata the last piece carries.
 */
export const FRAME_PIECE_BYTES = 14_000;

/**
 * Longest a host waits for a frame's earlier pieces once its last has come.
 * They are sent first on an ordered channel, so this only bounds a fault.
 */
export const PIECE_WAIT_MS = 500;

/** Phone to host: which squares of the video to keep scanning. */
export const WATCH_ACTION = "watch";

/** Host to phone: what one scan of the video found, sent without being asked. */
export const RESULT_ACTION = "result";

/**
 * Ceiling on the video stream's bitrate. Generous for its size, because what
 * the model has to find is a distant vehicle a few dozen pixels across, and
 * that is the first detail a starved encoder smears.
 */
export const VIDEO_MAX_BITRATE = 2_500_000;

/**
 * Frames a second the stream carries. A host scans about this many, so more
 * would spend upload on frames nobody reads.
 */
export const VIDEO_MAX_FRAME_RATE = 15;

/**
 * Oldest a pushed result may be when a scan picks it up. Past this the scan
 * waits for the next one, so a scan is never answered from before it began by
 * more than a result's own spacing.
 */
export const VIDEO_RESULT_MAX_AGE_MS = 400;

/** How long a square stays on the watch list after the last scan that asked for it. */
export const WATCH_KEEP_MS = 5_000;

/** How long after adding the stream its encoder settings are applied again, in case the first try was too early. */
export const SENDER_RETRY_MS = 1_000;

/** How often a video's stats are sampled at most, which is what its bitrate is measured over. */
export const VIDEO_STATS_MIN_GAP_MS = 500;

/** Bits in a byte, and bits in a megabit, for reporting a bitrate. */
export const BITS_PER_BYTE = 8;
export const BITS_PER_MEGABIT = 1_000_000;

/** The middle of the frame on either axis, where a square with no center sits. */
export const FRAME_MIDDLE = 0.5;

/**
 * The oldest a video frame's capture time is believed. The browser estimates
 * it from the stream's timing reports, and before the first one arrives the
 * estimate can be far off in either direction.
 */
export const FRAME_AGE_MAX_MS = 5_000;
