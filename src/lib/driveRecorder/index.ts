import {
  BehaviorSubject,
  catchError,
  combineLatest,
  defer,
  distinctUntilChanged,
  EMPTY,
  endWith,
  map,
  merge,
  Observable,
  of,
  repeat,
  startWith,
  Subject,
  switchMap,
  take,
  throwError,
} from "rxjs";
import { APP_RELEASE } from "@/lib/appRelease";
import { APP_URL } from "@/lib/branding";
import { escapeXml } from "@/lib/detectionSaver";
import type { RecordedSegment } from "@/lib/recordingStore";
import {
  BYTES_PER_MEGABYTE,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  RECORDING_BITS_PER_SECOND,
  RECORDING_DOWNLOAD_URL_LIFETIME_MS,
  RECORDING_MAX_PIECE_MS,
  RECORDING_MIME_TYPES,
  RECORDING_TIMESLICE_MS,
  XMP_BOX_UUID,
} from "./consts";
import type {
  DriveRecorder,
  DriveRecorderOptions,
  RecorderSnapshot,
  RecordingFailure,
} from "./types";

export * from "./consts";
export * from "./types";

/** The first container on the preference list this browser can record. */
export const pickMimeType = (
  isTypeSupported: (mimeType: string) => boolean,
): string | undefined => RECORDING_MIME_TYPES.find(isTypeSupported);

/**
 * Which kept clips to delete before a new one starts, given them oldest first.
 * The newest are kept, one fewer than `maxVideos`, because the clip about to
 * start is the last of them. An empty clip is never worth keeping, and does
 * not take a place.
 */
export const segmentsToPrune = (
  segments: readonly RecordedSegment[],
  maxVideos: number,
): number[] => {
  const doomed: number[] = [];
  let kept = 0;
  for (const segment of [...segments].reverse()) {
    if (segment.bytes === 0 || kept >= maxVideos - 1) {
      doomed.push(segment.id);
    } else {
      kept += 1;
    }
  }
  return doomed;
};

const pad = (value: number): string => String(value).padStart(2, "0");

/** The file a clip downloads as, named for the local time it started. */
export const recordingFileName = (
  startedAt: Date,
  mimeType: string,
): string => {
  const date = [
    startedAt.getFullYear(),
    pad(startedAt.getMonth() + 1),
    pad(startedAt.getDate()),
  ].join("-");
  const time = [
    pad(startedAt.getHours()),
    pad(startedAt.getMinutes()),
    pad(startedAt.getSeconds()),
  ].join("");
  const extension = mimeType.startsWith("video/mp4") ? "mp4" : "webm";
  return `dashradar-${date}-${time}.${extension}`;
};

/** Bytes in an MP4 box's header: its size, then its four-letter type. */
const BOX_HEADER_BYTES = 8;

const boxType = (view: DataView, offset: number): string =>
  String.fromCharCode(
    ...[0, 1, 2, 3].map((index) => view.getUint8(offset + 4 + index)),
  );

/**
 * The XMP packet saying what recorded a clip and when: the build as the
 * creator tool and the app's address as its contact, the same fields the
 * saved frames carry.
 */
export const recordingXmpPacket = (startedAt: Date): string =>
  [
    `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>`,
    `<x:xmpmeta xmlns:x="adobe:ns:meta/">`,
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`,
    `<rdf:Description rdf:about=""`,
    ` xmlns:xmp="http://ns.adobe.com/xap/1.0/"`,
    ` xmlns:Iptc4xmpCore="http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/"`,
    // A full instant rather than a date, so UTC is the unambiguous form.
    ` xmp:CreateDate="${startedAt.toISOString()}"`,
    ` xmp:CreatorTool="${escapeXml(APP_RELEASE)}">`,
    `<Iptc4xmpCore:CreatorContactInfo rdf:parseType="Resource">`,
    `<Iptc4xmpCore:CiUrlWork>${escapeXml(APP_URL)}</Iptc4xmpCore:CiUrlWork>`,
    `</Iptc4xmpCore:CreatorContactInfo>`,
    `</rdf:Description></rdf:RDF></x:xmpmeta>`,
    `<?xpacket end="w"?>`,
  ].join("");

/**
 * Where a new box goes in an MP4: ahead of the index of fragments when the
 * file ends in one, otherwise at the end. That index has to stay the last
 * thing in the file, because a player finds it by reading the final four
 * bytes, and it holds positions of everything before it, so nothing may be
 * inserted earlier either.
 */
const xmpBoxOffset = async (video: Blob): Promise<number> => {
  const tail = new DataView(await video.slice(-4).arrayBuffer());
  if (tail.byteLength < 4) {
    return video.size;
  }
  const start = video.size - tail.getUint32(0);
  if (start < 0 || start > video.size - BOX_HEADER_BYTES) {
    return video.size;
  }
  const head = new DataView(
    await video.slice(start, start + BOX_HEADER_BYTES).arrayBuffer(),
  );
  return boxType(head, 0) === "mfra" ? start : video.size;
};

/**
 * A copy of a clip that says it was recorded by this app, as an XMP packet in
 * the box the XMP specification defines for MP4. The video is not re-encoded
 * and no existing byte moves ahead of the packet. A WebM clip is returned as
 * it is: its metadata sits inside a structure that cannot be added to without
 * rewriting the file.
 */
export const stampRecording = async (
  video: Blob,
  mimeType: string,
  startedAt: Date,
): Promise<Blob> => {
  if (!mimeType.startsWith("video/mp4")) {
    return video;
  }
  const packet = new TextEncoder().encode(recordingXmpPacket(startedAt));
  const lead = new DataView(
    new ArrayBuffer(BOX_HEADER_BYTES + XMP_BOX_UUID.length),
  );
  lead.setUint32(0, lead.byteLength + packet.byteLength);
  [..."uuid"].forEach((letter, index) => {
    lead.setUint8(4 + index, letter.charCodeAt(0));
  });
  XMP_BOX_UUID.forEach((byte, index) => {
    lead.setUint8(BOX_HEADER_BYTES + index, byte);
  });
  const offset = await xmpBoxOffset(video);
  return new Blob([video.slice(0, offset), lead, packet, video.slice(offset)], {
    type: video.type,
  });
};

/** The size of the frames a stream is delivering right now, as one value. */
const frameSize = (stream: MediaStream): string => {
  const settings = stream.getVideoTracks()[0]?.getSettings();
  return settings ? `${settings.width}x${settings.height}` : "";
};

const megabytes = new Intl.NumberFormat(undefined, {
  style: "unit",
  unit: "megabyte",
  maximumFractionDigits: 0,
});

const startTime = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});

/** How much video and how much storage, as it reads on a row: "5 min · 290 MB". */
export const recordingAmount = (durationMs: number, bytes: number): string => {
  const length =
    durationMs < MS_PER_MINUTE
      ? `${Math.max(1, Math.round(durationMs / MS_PER_SECOND))} sec`
      : `${Math.round(durationMs / MS_PER_MINUTE)} min`;
  return `${length} · ${megabytes.format(bytes / BYTES_PER_MEGABYTE)}`;
};

/** When a clip started, in local time, as it names the clip on a row. */
export const recordingStarted = (segment: RecordedSegment): string =>
  startTime.format(new Date(segment.id));

const failureOf = (error: unknown): RecordingFailure =>
  error instanceof DOMException && error.name === "QuotaExceededError"
    ? "storage"
    : "recorder";

const downloadBlob = (blob: Blob, name: string): void => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, RECORDING_DOWNLOAD_URL_LIFETIME_MS);
};

/**
 * Records the camera as a rolling window of video kept on the device. The
 * window is a chain of self-contained clips, because a recording cannot have
 * its beginning trimmed: each clip runs for the chosen length, and starting one
 * deletes the oldest so that no more than the chosen number are kept.
 * It records the camera's own stream rather than a copy, so the camera being
 * stopped is what ends a recording and nothing here can hold it open.
 */
export const createDriveRecorder = ({
  store,
  minutes,
  maxVideos,
  bitsPerSecond = RECORDING_BITS_PER_SECOND,
  createRecorder = (stream, options) => new MediaRecorder(stream, options),
  isTypeSupported = (mimeType) =>
    typeof MediaRecorder !== "undefined" &&
    MediaRecorder.isTypeSupported(mimeType),
  now = Date.now,
  download = downloadBlob,
}: DriveRecorderOptions): DriveRecorder => {
  const stream$ = new BehaviorSubject<MediaStream | undefined>(undefined);
  const enabled$ = new BehaviorSubject(false);
  const minutes$ = new BehaviorSubject(minutes);
  const maxVideos$ = new BehaviorSubject(maxVideos);
  /** Bumped to abandon the clip in progress and start another. */
  const restart$ = new BehaviorSubject(0);
  /** A write that failed, which can be a clip's last piece landing after it ended. */
  const writeFailure$ = new Subject<unknown>();
  let lastSegmentId = 0;

  /**
   * Every store write, one after another. The order is load-bearing twice
   * over: a clip is registered before its first piece, and the clip before it
   * has its last piece on record before the count decides what to delete.
   */
  let writes: Promise<unknown> = Promise.resolve();
  const enqueue = (write: () => Promise<unknown>) => {
    const written = writes.then(write);
    // A failed write is reported once and does not stop the ones behind it.
    writes = written.catch((error: unknown) => {
      writeFailure$.next(error);
    });
  };

  /**
   * One clip: subscribing starts a recorder, which emits once it is running.
   * Completes when the clip is full or the camera stops, and errors if the
   * recorder does. Unsubscribing stops the recorder, and the handler that
   * stores its pieces deliberately outlives the subscription, because the last
   * piece arrives after the stop that asked for it.
   */
  const recordSegment = (stream: MediaStream, mimeType: string) =>
    new Observable<void>((subscriber) => {
      lastSegmentId = Math.max(now(), lastSegmentId + 1);
      const segment: RecordedSegment = {
        id: lastSegmentId,
        mimeType,
        bytes: 0,
        durationMs: 0,
      };
      const keepMs = minutes$.value * MS_PER_MINUTE;
      const size = frameSize(stream);
      let seq = 0;
      let lastPieceAt = segment.id;
      enqueue(async () => {
        const kept = await store.list();
        await Promise.all(
          segmentsToPrune(kept, maxVideos$.value).map((id) => store.remove(id)),
        );
        await store.begin({ ...segment });
      });

      let recorder: ReturnType<typeof createRecorder>;
      try {
        recorder = createRecorder(stream, {
          mimeType,
          videoBitsPerSecond: bitsPerSecond,
        });
      } catch (error) {
        subscriber.error(error);
        return undefined;
      }
      recorder.onstart = () => {
        subscriber.next();
      };
      recorder.ondataavailable = ({ data }) => {
        if (data.size === 0) {
          return;
        }
        const at = now();
        segment.durationMs += Math.min(
          at - lastPieceAt,
          RECORDING_MAX_PIECE_MS,
        );
        lastPieceAt = at;
        segment.bytes += data.size;
        const record = { ...segment };
        const position = seq;
        seq += 1;
        enqueue(() => store.append(record, position, data));
        // A clip also ends when the frames change size, as they do when the
        // phone is turned: an H.264 MP4 declares one size up front, and video
        // of another size written into it does not play.
        const full = segment.durationMs >= keepMs;
        if (!subscriber.closed && (full || frameSize(stream) !== size)) {
          subscriber.complete();
        }
      };
      recorder.onstop = () => {
        if (subscriber.closed) {
          return;
        }
        // A recorder that stops itself with nothing recorded would be started
        // again at once, forever.
        if (seq === 0) {
          subscriber.error(new Error("The recorder stopped before recording"));
          return;
        }
        subscriber.complete();
      };
      recorder.onerror = (event) => {
        subscriber.error(
          "error" in event ? event.error : new Error("The recorder failed"),
        );
      };
      try {
        recorder.start(RECORDING_TIMESLICE_MS);
      } catch (error) {
        subscriber.error(error);
        return undefined;
      }
      return () => {
        if (recorder.state !== "inactive") {
          recorder.stop();
        }
      };
    });

  /** Clip after clip for as long as the camera stream is live. */
  const recordStream = (stream: MediaStream, mimeType: string) =>
    defer(() => recordSegment(stream, mimeType)).pipe(
      repeat({ delay: () => (stream.active ? of(undefined) : EMPTY) }),
    );

  const snapshot$ = combineLatest([
    stream$.pipe(distinctUntilChanged()),
    enabled$.pipe(distinctUntilChanged()),
    restart$,
  ]).pipe(
    switchMap(([stream, enabled]): Observable<RecorderSnapshot> => {
      if (!enabled) {
        return of({ status: "off" });
      }
      if (!stream) {
        return of({ status: "waiting" });
      }
      const mimeType = pickMimeType(isTypeSupported);
      if (!mimeType) {
        return of({ status: "unsupported" });
      }
      const waiting: RecorderSnapshot = { status: "waiting" };
      return merge(
        recordStream(stream, mimeType).pipe(
          map((): RecorderSnapshot => ({ status: "recording" })),
          startWith(waiting),
          endWith(waiting),
        ),
        writeFailure$.pipe(
          take(1),
          switchMap((error) => throwError(() => error)),
        ),
      ).pipe(
        // Terminal for this camera and this flip of the switch: a disk that is
        // full stays full, and the status is what says so.
        catchError((error: unknown) =>
          of<RecorderSnapshot>({ status: "failed", failure: failureOf(error) }),
        ),
      );
    }),
    distinctUntilChanged(
      (previous, next) =>
        previous.status === next.status && previous.failure === next.failure,
    ),
  );

  let snapshot: RecorderSnapshot = { status: "off" };
  const listeners = new Set<() => void>();
  const subscription = snapshot$.subscribe((next) => {
    snapshot = next;
    for (const listener of [...listeners]) {
      listener();
    }
  });

  const list = async () =>
    (await store.list()).filter(({ bytes }) => bytes > 0);

  return {
    getSnapshot: () => snapshot,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    setStream: (stream) => {
      stream$.next(stream);
    },
    setEnabled: (enabled) => {
      enabled$.next(enabled);
    },
    setMinutes: (next) => {
      minutes$.next(next);
    },
    setMaxVideos: (next) => {
      maxVideos$.next(next);
    },
    list,
    read: (id) => store.read(id),
    save: async (only) => {
      const kept = (await list()).filter(
        ({ id }) => only === undefined || id === only,
      );
      let saved = 0;
      for (const { id, mimeType } of kept) {
        const video = await store.read(id);
        if (video) {
          const startedAt = new Date(id);
          download(
            await stampRecording(video, mimeType, startedAt),
            recordingFileName(startedAt, mimeType),
          );
          saved += 1;
        }
      }
      return saved;
    },
    erase: async (only) => {
      // Listed before the restart, so the clip the restart begins is not
      // among the ones deleted.
      const kept = (await store.list()).filter(
        ({ id }) => only === undefined || id === only,
      );
      // A clip still being written is abandoned for a fresh one, or the
      // recorder would go on handing pieces to a clip that is gone.
      if (kept.some(({ id }) => id === lastSegmentId)) {
        restart$.next(restart$.value + 1);
      }
      await Promise.all(kept.map(({ id }) => store.remove(id)));
    },
    destroy: () => {
      subscription.unsubscribe();
    },
  };
};
