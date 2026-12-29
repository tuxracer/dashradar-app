/** Path that opens the app in host mode, scanning for a paired phone. */
export const HOST_PATH = "/host";

/**
 * Start of the path a host's QR code hands to a phone. Each path here needs a
 * matching rewrite in vercel.json, or a first visit to it is a 404.
 */
export const PAIR_PATH_PREFIX = "/pair/";

/** Where a phone keeps the host it is paired with. */
export const PAIRING_STORAGE_KEY = "remotePairing";

/** Where a host keeps its own pairing, so a reload does not unpair the phone. */
export const HOST_PAIRING_STORAGE_KEY = "remoteHostPairing";

/** Random bytes behind each half of a pairing. The secret is the only lock. */
export const PAIRING_ID_BYTES = 16;

/**
 * Asked before a pairing link is accepted. A link is enough to point the
 * camera's frames at whoever made it, so opening one must never pair silently.
 */
export const PAIR_CONFIRM_MESSAGE =
  "Pair with this computer? Camera frames will be sent to it for scanning.";
