/**
 * One recorded clip: a self-contained video file, stored as the pieces the
 * recorder produced. The totals are rewritten with every piece, so a clip cut
 * short by a crash still says how much of it there is.
 */
export type RecordedSegment = {
  /** The clip's start as epoch milliseconds, which is also its order. */
  id: number;
  /** The container and codec it was recorded in, as a MIME type. */
  mimeType: string;
  bytes: number;
  /** How much video the clip holds, not how long ago it started. */
  durationMs: number;
};

/**
 * Where recorded video is kept on the device. Pieces are written as they
 * arrive, never held for the clip to finish, since the clip that matters most
 * is the one the app did not get to finish.
 */
export type RecordingStore = {
  /** Registers a clip, which has to happen before its first piece. */
  begin: (segment: RecordedSegment) => Promise<void>;
  /**
   * Adds a piece and the clip's new totals. A piece for a clip that has been
   * removed is dropped, so a recorder's last piece cannot bring one back.
   */
  append: (segment: RecordedSegment, seq: number, chunk: Blob) => Promise<void>;
  /** Every clip, oldest first, without its video. */
  list: () => Promise<RecordedSegment[]>;
  /** One clip's video as a single file, or undefined once it is gone. */
  read: (id: number) => Promise<Blob | undefined>;
  remove: (id: number) => Promise<void>;
};
