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
