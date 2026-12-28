/** IndexedDB database holding the recorded video. */
export const RECORDING_DB_NAME = "drive-recording";

/** One record per clip: when it started, its container, and its running size. */
export const RECORDING_SEGMENTS_STORE_NAME = "segments";

/** The pieces of each clip as the recorder handed them over, in order. */
export const RECORDING_CHUNKS_STORE_NAME = "chunks";
