import {
  RECORDING_CHUNKS_STORE_NAME,
  RECORDING_DB_NAME,
  RECORDING_SEGMENTS_STORE_NAME,
} from "./consts";
import type { RecordedSegment, RecordingStore } from "./types";

export * from "./consts";
export * from "./types";

/** A stored piece of a clip. `seq` orders the pieces within it. */
type StoredChunk = {
  segmentId: number;
  seq: number;
  blob: Blob;
};

const idbRequest = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("IndexedDB request failed"));
    };
  });

/** Resolves once everything queued on the transaction is on disk. */
const idbCommit = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => {
      resolve();
    };
    transaction.onerror = () => {
      reject(transaction.error ?? new Error("IndexedDB write failed"));
    };
    transaction.onabort = () => {
      reject(transaction.error ?? new Error("IndexedDB write aborted"));
    };
  });

/** Every piece of one clip, as a key range over [segmentId, seq]. */
const chunksOf = (id: number): IDBKeyRange =>
  IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);

/**
 * The recorded video, in IndexedDB because it holds large binary data on disk
 * and survives the app being closed mid-drive. A stored piece is read back as a
 * reference to its file, so assembling a clip does not load it into memory.
 */
export const createIndexedDbRecordingStore = (
  name: string = RECORDING_DB_NAME,
): RecordingStore => {
  let opening: Promise<IDBDatabase> | undefined;
  const open = () => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = window.indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(RECORDING_SEGMENTS_STORE_NAME, {
          keyPath: "id",
        });
        request.result.createObjectStore(RECORDING_CHUNKS_STORE_NAME, {
          keyPath: ["segmentId", "seq"],
        });
      };
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        // Forgotten, so the next call tries again instead of failing forever.
        opening = undefined;
        reject(request.error ?? new Error("IndexedDB open failed"));
      };
    });
    return opening;
  };
  const transact = async (mode: IDBTransactionMode) => {
    const transaction = (await open()).transaction(
      [RECORDING_SEGMENTS_STORE_NAME, RECORDING_CHUNKS_STORE_NAME],
      mode,
    );
    return {
      transaction,
      segments: transaction.objectStore(RECORDING_SEGMENTS_STORE_NAME),
      chunks: transaction.objectStore(RECORDING_CHUNKS_STORE_NAME),
    };
  };

  return {
    begin: async (segment) => {
      const { transaction, segments } = await transact("readwrite");
      segments.put(segment);
      await idbCommit(transaction);
    },
    append: async (segment, seq, blob) => {
      const { transaction, segments, chunks } = await transact("readwrite");
      const committed = idbCommit(transaction);
      // Read inside the write's own transaction, so a removal cannot land
      // between the check and the write.
      const known = segments.get(segment.id);
      known.onsuccess = () => {
        if (known.result === undefined) {
          return;
        }
        const chunk: StoredChunk = { segmentId: segment.id, seq, blob };
        chunks.put(chunk);
        segments.put(segment);
      };
      await committed;
    },
    list: async () => {
      const { segments } = await transact("readonly");
      const all: RecordedSegment[] = await idbRequest(segments.getAll());
      return all;
    },
    read: async (id) => {
      const { segments, chunks } = await transact("readonly");
      const reading = idbRequest<StoredChunk[]>(chunks.getAll(chunksOf(id)));
      const segment: RecordedSegment | undefined = await idbRequest(
        segments.get(id),
      );
      const stored = await reading;
      if (!segment || stored.length === 0) {
        return undefined;
      }
      return new Blob(
        stored.map(({ blob }) => blob),
        { type: segment.mimeType },
      );
    },
    remove: async (id) => {
      const { transaction, segments, chunks } = await transact("readwrite");
      segments.delete(id);
      chunks.delete(chunksOf(id));
      await idbCommit(transaction);
    },
  };
};
