import {
  HOST_PATH,
  HOST_PAIRING_STORAGE_KEY,
  PAIRING_ID_BYTES,
  PAIRING_STORAGE_KEY,
  PAIR_CONFIRM_MESSAGE,
  PAIR_PATH_PREFIX,
} from "./consts";
import type { RemotePairing } from "./types";
import { isRemotePairing } from "./types";

export * from "./consts";
export * from "./types";

const randomHex = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(PAIRING_ID_BYTES)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

const read = (key: string): RemotePairing | undefined => {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : undefined;
    return isRemotePairing(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

const write = (key: string, pairing: RemotePairing): boolean => {
  try {
    window.localStorage.setItem(key, JSON.stringify(pairing));
    return true;
  } catch {
    return false;
  }
};

/** The link a host shows as a QR code. */
export const pairingUrl = (origin: string, pairing: RemotePairing): string =>
  `${origin}${PAIR_PATH_PREFIX}${pairing.room}.${pairing.secret}`;

/** The pairing a URL path carries, if it is a well-formed pairing link. */
export const parsePairingPath = (path: string): RemotePairing | undefined => {
  if (!path.startsWith(PAIR_PATH_PREFIX)) {
    return undefined;
  }
  const [room, secret, ...rest] = path
    .slice(PAIR_PATH_PREFIX.length)
    .split(".");
  const pairing = { room, secret };
  return rest.length === 0 && isRemotePairing(pairing) ? pairing : undefined;
};

/** The host this phone is paired with, if any. */
export const loadPairing = (): RemotePairing | undefined =>
  read(PAIRING_STORAGE_KEY);

export const clearPairing = (): void => {
  try {
    window.localStorage.removeItem(PAIRING_STORAGE_KEY);
  } catch {
    // Storage is unavailable, so there was nothing stored to clear.
  }
};

/** This host's own pairing, minted on first use and kept across reloads. */
export const hostPairing = (): RemotePairing => {
  const stored = read(HOST_PAIRING_STORAGE_KEY);
  if (stored) {
    return stored;
  }
  const minted = { room: randomHex(), secret: randomHex() };
  write(HOST_PAIRING_STORAGE_KEY, minted);
  return minted;
};

export const isHostMode = (): boolean => window.location.pathname === HOST_PATH;

/**
 * Take a pairing off the URL this page was opened with, after asking. The page
 * moves to the root either way, so a reload neither asks again nor leaves the
 * secret in the address bar.
 */
export const acceptPairingFromUrl = (): void => {
  const pairing = parsePairingPath(window.location.pathname);
  if (!pairing) {
    return;
  }
  window.history.replaceState(null, "", "/");
  if (window.confirm(PAIR_CONFIRM_MESSAGE)) {
    write(PAIRING_STORAGE_KEY, pairing);
  }
};
