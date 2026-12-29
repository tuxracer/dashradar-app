import { isPlainObject, isString } from "remeda";

/** What a phone and its host both hold: the room to meet in and its password. */
export type RemotePairing = {
  room: string;
  secret: string;
};

const PAIRING_PART = /^[0-9a-f]{16,64}$/;

export const isRemotePairing = (value: unknown): value is RemotePairing =>
  isPlainObject(value) &&
  isString(value.room) &&
  PAIRING_PART.test(value.room) &&
  isString(value.secret) &&
  PAIRING_PART.test(value.secret);
