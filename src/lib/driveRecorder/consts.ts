/**
 * How often the recorder hands over what it has, which is also the most video
 * a crash or a killed tab can lose.
 */
export const RECORDING_TIMESLICE_MS = 4_000;

/**
 * The video bitrate asked of the encoder. It bounds storage whatever size the
 * camera grants: about 60 MB a minute.
 */
export const RECORDING_BITS_PER_SECOND = 8_000_000;

/**
 * Containers to record in, best first. H.264 comes before VP9 because a phone
 * encodes it in hardware, and continuous software encoding is heat this app
 * cannot afford. MP4 comes before WebM because more players open it.
 */
export const RECORDING_MIME_TYPES = [
  "video/mp4;codecs=avc1.640028",
  "video/mp4;codecs=avc1.42E01E",
  "video/mp4",
  "video/webm;codecs=h264",
  "video/webm;codecs=vp9",
  "video/webm",
] as const;

/**
 * The most video one piece is counted as holding. An encoder hands pieces
 * over on its own schedule, often several timeslices apart, so this sits well
 * above the timeslice. It exists for the piece that follows a stretch with no
 * frames at all (a camera the browser muted in the background): counting that
 * gap as video would rotate real footage out for nothing.
 */
export const RECORDING_MAX_PIECE_MS = 30_000;

/** Milliseconds in the unit the video length setting is picked in. */
export const MS_PER_MINUTE = 60_000;

/** How long a download's object URL is kept before it is revoked. */
export const RECORDING_DOWNLOAD_URL_LIFETIME_MS = 60_000;

/** Bytes in the unit a clip's size is shown in. */
export const BYTES_PER_MEGABYTE = 1_000_000;

/** Milliseconds in a second, the unit a clip under a minute is shown in. */
export const MS_PER_SECOND = 1_000;

/**
 * The id of the box an MP4 carries its XMP packet in, as the XMP
 * specification assigns it (part 3, storage in files).
 */
export const XMP_BOX_UUID = [
  0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91,
  0xe3, 0xaf, 0xac,
] as const;
