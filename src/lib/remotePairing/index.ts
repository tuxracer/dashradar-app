import {
  HOST_HASH,
  HOST_PAIRING_STORAGE_KEY,
  PAIRING_ID_BYTES,
  PAIRING_STORAGE_KEY,
  PAIR_CONFIRM_MESSAGE,
  PAIR_HASH_PREFIX,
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
  `${origin}/${PAIR_HASH_PREFIX}${pairing.room}.${pairing.secret}`;

/** The pairing a URL fragment carries, if it is a well-formed pairing link. */
export const parsePairingHash = (hash: string): RemotePairing | undefined => {
  if (!hash.startsWith(PAIR_HASH_PREFIX)) {
    return undefined;
  }
  const [room, secret, ...rest] = hash
    .slice(PAIR_HASH_PREFIX.length)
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

export const isHostMode = (): boolean => window.location.hash === HOST_HASH;

/**
 * Take a pairing off the URL this page was opened with, after asking. The
 * fragment is removed either way, so a reload neither asks again nor leaves the
 * secret in the address bar.
 */
export const acceptPairingFromUrl = (): void => {
  const pairing = parsePairingHash(window.location.hash);
  if (!pairing) {
    return;
  }
  window.history.replaceState(
    null,
    "",
    window.location.pathname + window.location.search,
  );
  if (window.confirm(PAIR_CONFIRM_MESSAGE)) {
    write(PAIRING_STORAGE_KEY, pairing);
  }
};

/**
 * Reload when the fragment changes to one this module acts on. Editing only the
 * fragment of an open page does not load it again, and both modes are decided
 * at startup.
 */
export const reloadOnRemoteHash = (): void => {
  window.addEventListener("hashchange", () => {
    if (isHostMode() || parsePairingHash(window.location.hash)) {
      window.location.reload();
    }
  });
};
