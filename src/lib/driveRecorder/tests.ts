import { describe, expect, it, vi } from "vitest";
import {
  createDriveRecorder,
  MS_PER_MINUTE,
  pickMimeType,
  RECORDING_MIME_TYPES,
  RECORDING_TIMESLICE_MS,
  recordingFileName,
  segmentsToPrune,
  stampRecording,
} from "@/lib/driveRecorder";
import type { RecorderLike } from "@/lib/driveRecorder";
import type { RecordedSegment, RecordingStore } from "@/lib/recordingStore";

/** A recording store held in memory, with the real one's drop-if-removed rule. */
const memoryStore = () => {
  const segments = new Map<number, RecordedSegment>();
  const chunks = new Map<number, Blob[]>();
  let failWith: unknown;
  const store: RecordingStore = {
    begin: async (segment) => {
      segments.set(segment.id, segment);
      chunks.set(segment.id, []);
    },
    append: async (segment, seq, chunk) => {
      if (failWith) {
        throw failWith;
      }
      const held = chunks.get(segment.id);
      if (!held) {
        return;
      }
      held[seq] = chunk;
      segments.set(segment.id, segment);
    },
    list: async () => [...segments.values()].sort((a, b) => a.id - b.id),
    read: async (id) => {
      const held = chunks.get(id);
      return held?.length ? new Blob(held) : undefined;
    },
    remove: async (id) => {
      segments.delete(id);
      chunks.delete(id);
    },
  };
  return {
    store,
    segments,
    chunks,
    refuseWrites: (error: unknown) => {
      failWith = error;
    },
  };
};

/** A MediaRecorder stand-in a test drives by hand. */
class FakeRecorder implements RecorderLike {
  state: RecordingState = "inactive";
  onstart: RecorderLike["onstart"] = null;
  ondataavailable: RecorderLike["ondataavailable"] = null;
  onstop: RecorderLike["onstop"] = null;
  onerror: RecorderLike["onerror"] = null;

  start() {
    this.state = "recording";
    this.onstart?.call(this as never, new Event("start"));
  }

  /** Like the real one: a last piece, then the stop event. */
  stop() {
    this.state = "inactive";
    this.emit(10);
    this.onstop?.call(this as never, new Event("stop"));
  }

  /** Hand over a piece of `size` bytes. */
  emit(size: number) {
    const data = new Blob([new Uint8Array(size)]);
    this.ondataavailable?.call(this as never, { data } as BlobEvent);
  }
}

const fakeStream = () => {
  const settings = { width: 1920, height: 1080 };
  const stream = {
    active: true,
    getVideoTracks: () => [{ getSettings: () => ({ ...settings }) }],
  };
  return {
    stream: stream as unknown as MediaStream,
    end: () => {
      stream.active = false;
    },
    /** What turning the phone does to the frames. */
    turn: () => {
      [settings.width, settings.height] = [settings.height, settings.width];
    },
  };
};

/** Lets the store's queued writes settle. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

const mount = (minutes = 1, maxVideos = 2) => {
  const memory = memoryStore();
  const recorders: FakeRecorder[] = [];
  let clock = 1_000_000;
  const download = vi.fn();
  const recorder = createDriveRecorder({
    store: memory.store,
    minutes,
    maxVideos,
    createRecorder: () => {
      const created = new FakeRecorder();
      recorders.push(created);
      return created;
    },
    isTypeSupported: (mimeType) => mimeType === "video/webm",
    now: () => clock,
    download,
  });
  /** Advance the clock and have the live recorder hand a piece over. */
  const piece = (size = 100, afterMs = RECORDING_TIMESLICE_MS) => {
    clock += afterMs;
    recorders[recorders.length - 1].emit(size);
  };
  return { ...memory, recorder, recorders, piece, download };
};

const PIECES_PER_MINUTE = MS_PER_MINUTE / RECORDING_TIMESLICE_MS;

describe("pickMimeType", () => {
  it("takes the first container on the list the browser supports", () => {
    const supported = new Set<string>(RECORDING_MIME_TYPES.slice(2));
    expect(pickMimeType((type) => supported.has(type))).toBe(
      RECORDING_MIME_TYPES[2],
    );
  });

  it("reports nothing when the browser supports none", () => {
    expect(pickMimeType(() => false)).toBeUndefined();
  });
});

describe("segmentsToPrune", () => {
  const clip = (id: number, minutes: number, bytes = 1): RecordedSegment => ({
    id,
    mimeType: "video/webm",
    bytes,
    durationMs: minutes * MS_PER_MINUTE,
  });

  it("leaves room for the clip about to start", () => {
    const kept = [clip(1, 5), clip(2, 5), clip(3, 5)];
    expect(segmentsToPrune(kept, 3)).toEqual([1]);
    expect(segmentsToPrune(kept, 2)).toEqual([2, 1]);
    expect(segmentsToPrune(kept, 5)).toEqual([]);
  });

  // An empty clip is deleted anyway, so counting it would cost a real one.
  it("does not count an empty clip against the number kept", () => {
    const kept = [clip(1, 5), clip(2, 5), clip(3, 0, 0)];
    expect(segmentsToPrune(kept, 3)).toEqual([3]);
  });

  it("drops an empty clip wherever it sits", () => {
    const kept = [clip(1, 1), clip(2, 0, 0)];
    expect(segmentsToPrune(kept, 5)).toEqual([2]);
  });
});

describe("recordingFileName", () => {
  it("names the file for the local time and the container", () => {
    const startedAt = new Date(2026, 11, 27, 9, 5, 7);
    expect(recordingFileName(startedAt, "video/mp4;codecs=avc1.640028")).toBe(
      "dashradar-2026-12-27-090507.mp4",
    );
    expect(recordingFileName(startedAt, "video/webm")).toMatch(/\.webm$/);
  });
});

describe("stampRecording", () => {
  const box = (type: string, payload: number[] = []) => {
    const bytes = new Uint8Array(8 + payload.length);
    new DataView(bytes.buffer).setUint32(0, bytes.length);
    bytes.set(
      [...type].map((letter) => letter.charCodeAt(0)),
      4,
    );
    bytes.set(payload, 8);
    return bytes;
  };
  /** The top-level boxes of a file, as [type, offset, size]. */
  const boxes = async (file: Blob) => {
    const view = new DataView(await file.arrayBuffer());
    const found: [string, number, number][] = [];
    for (let at = 0; at < view.byteLength; at += view.getUint32(at)) {
      const type = String.fromCharCode(
        ...[4, 5, 6, 7].map((index) => view.getUint8(at + index)),
      );
      found.push([type, at, view.getUint32(at)]);
    }
    return found;
  };
  const startedAt = new Date(2026, 11, 27, 9, 5, 7);

  it("adds the packet as a box of its own and leaves the video's bytes alone", async () => {
    const video = new Blob(
      [box("ftyp", [1, 2]), box("moov", [3]), box("mdat")],
      {
        type: "video/mp4",
      },
    );
    const stamped = await stampRecording(video, "video/mp4", startedAt);
    const found = await boxes(stamped);
    expect(found.map(([type]) => type)).toEqual([
      "ftyp",
      "moov",
      "mdat",
      "uuid",
    ]);
    expect(
      new Uint8Array(await stamped.slice(0, video.size).arrayBuffer()),
    ).toEqual(new Uint8Array(await video.arrayBuffer()));
    expect(await stamped.text()).toContain("https://dashradar.app");
    expect(stamped.type).toBe("video/mp4");
  });

  // A player finds the fragment index through the file's last four bytes,
  // so the index has to stay last, and nothing ahead of it may move.
  it("goes ahead of a fragment index rather than after it", async () => {
    // The index ends with its own size, which is what the last bytes hold.
    const index = box("mfra", [0, 0, 0, 12]);
    const video = new Blob([box("ftyp"), box("moof"), box("mdat"), index]);
    const stamped = await stampRecording(video, "video/mp4", startedAt);
    const found = await boxes(stamped);
    expect(found.map(([type]) => type)).toEqual([
      "ftyp",
      "moof",
      "mdat",
      "uuid",
      "mfra",
    ]);
    expect(found.slice(0, 3)).toEqual((await boxes(video)).slice(0, 3));
  });

  it("leaves a WebM clip as it is", async () => {
    const video = new Blob([new Uint8Array([1, 2, 3])]);
    expect(await stampRecording(video, "video/webm", startedAt)).toBe(video);
  });
});

describe("createDriveRecorder", () => {
  it("records nothing while the switch is off", () => {
    const { recorder, recorders } = mount();
    recorder.setStream(fakeStream().stream);
    expect(recorders).toHaveLength(0);
    expect(recorder.getSnapshot().status).toBe("off");
  });

  it("waits for a camera once switched on, then records it", () => {
    const { recorder, recorders } = mount();
    recorder.setEnabled(true);
    expect(recorder.getSnapshot().status).toBe("waiting");
    recorder.setStream(fakeStream().stream);
    expect(recorders).toHaveLength(1);
    expect(recorder.getSnapshot().status).toBe("recording");
  });

  it("reports a browser with no usable container as unsupported", () => {
    const recorder = createDriveRecorder({
      store: memoryStore().store,
      minutes: 1,
      maxVideos: 2,
      createRecorder: () => new FakeRecorder(),
      isTypeSupported: () => false,
    });
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    expect(recorder.getSnapshot().status).toBe("unsupported");
  });

  it("stores each piece as it arrives", async () => {
    const { recorder, piece, chunks, segments } = mount();
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    piece(100);
    piece(50);
    await settle();
    const [segment] = [...segments.values()];
    expect(chunks.get(segment.id)).toHaveLength(2);
    expect(segment.bytes).toBe(150);
    expect(segment.durationMs).toBe(RECORDING_TIMESLICE_MS * 2);
  });

  it("starts a new clip once the current one holds the chosen length", async () => {
    const { recorder, recorders, piece, segments } = mount(1);
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    for (let index = 0; index < PIECES_PER_MINUTE; index += 1) {
      piece();
    }
    await settle();
    expect(recorders).toHaveLength(2);
    expect(recorders[0].state).toBe("inactive");
    expect(recorders[1].state).toBe("recording");
    expect(segments.size).toBe(2);
    expect(recorder.getSnapshot().status).toBe("recording");
  });

  // The stop that ends a clip is what makes the recorder hand over its last
  // piece, by which time nothing is subscribed to that clip any more.
  it("stores the piece a recorder hands over after its clip ended", async () => {
    const { recorder, piece, chunks, segments } = mount(1);
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    for (let index = 0; index < PIECES_PER_MINUTE; index += 1) {
      piece();
    }
    await settle();
    const [first] = [...segments.keys()].sort((a, b) => a - b);
    expect(chunks.get(first)).toHaveLength(PIECES_PER_MINUTE + 1);
  });

  it("never keeps more clips than the number chosen, the one in progress included", async () => {
    const { recorder, piece, segments } = mount(1, 3);
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    for (let index = 0; index < PIECES_PER_MINUTE * 6; index += 1) {
      piece();
      await settle();
      expect(segments.size).toBeLessThanOrEqual(3);
    }
    expect(segments.size).toBe(3);
  });

  it("deletes down to a smaller number when the next clip starts", async () => {
    const { recorder, piece, segments } = mount(1, 3);
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    for (let index = 0; index < PIECES_PER_MINUTE * 2.5; index += 1) {
      piece();
      await settle();
    }
    expect(segments.size).toBe(3);
    recorder.setMaxVideos(2);
    for (let index = 0; index < PIECES_PER_MINUTE; index += 1) {
      piece();
      await settle();
    }
    expect(segments.size).toBe(2);
  });

  // A muted camera produces no frames, so its empty pieces are not footage
  // and must not push real footage out of the window.
  it("does not count empty pieces toward a clip's length", async () => {
    const { recorder, recorders, piece } = mount(1);
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    for (let index = 0; index < PIECES_PER_MINUTE * 2; index += 1) {
      piece(0);
    }
    await settle();
    expect(recorders).toHaveLength(1);
  });

  // The first piece after a camera comes back from the background spans the
  // whole time it was away, none of which is video.
  it("counts a piece that took an hour as far less than an hour of video", async () => {
    const { recorder, recorders, piece, segments } = mount(10);
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    piece(100, 60 * MS_PER_MINUTE);
    await settle();
    expect(recorders).toHaveLength(1);
    const [segment] = [...segments.values()];
    expect(segment.durationMs).toBeLessThan(MS_PER_MINUTE);
  });

  it("starts a new clip when the frames change size", async () => {
    const { recorder, recorders, piece, segments } = mount(10);
    const { stream, turn } = fakeStream();
    recorder.setEnabled(true);
    recorder.setStream(stream);
    piece();
    turn();
    piece();
    await settle();
    expect(recorders).toHaveLength(2);
    expect(segments.size).toBe(2);
  });

  it("stops recording when the switch goes off", () => {
    const { recorder, recorders } = mount();
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    recorder.setEnabled(false);
    expect(recorders[0].state).toBe("inactive");
    expect(recorder.getSnapshot().status).toBe("off");
  });

  // The camera stopping ends the recorder by itself. Starting another on the
  // dead stream would stop at once and be started again without end.
  it("goes back to waiting when the camera stops, without starting another", async () => {
    const { recorder, recorders, piece } = mount();
    const { stream, end } = fakeStream();
    recorder.setEnabled(true);
    recorder.setStream(stream);
    piece();
    end();
    recorders[0].stop();
    await settle();
    expect(recorders).toHaveLength(1);
    expect(recorder.getSnapshot().status).toBe("waiting");
  });

  it("records a new camera stream when one replaces the last", () => {
    const { recorder, recorders } = mount();
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    recorder.setStream(fakeStream().stream);
    expect(recorders).toHaveLength(2);
    expect(recorders[0].state).toBe("inactive");
    expect(recorders[1].state).toBe("recording");
  });

  it("fails, and says the storage did it, when the device is out of space", async () => {
    const { recorder, recorders, piece, refuseWrites } = mount();
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    refuseWrites(new DOMException("full", "QuotaExceededError"));
    piece();
    await settle();
    expect(recorder.getSnapshot()).toEqual({
      status: "failed",
      failure: "storage",
    });
    expect(recorders[0].state).toBe("inactive");
    expect(recorders).toHaveLength(1);
  });

  it("fails when the recorder stops itself before recording anything", () => {
    const { recorder, recorders } = mount();
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    recorders[0].state = "inactive";
    recorders[0].onstop?.call(recorders[0] as never, new Event("stop"));
    expect(recorder.getSnapshot().status).toBe("failed");
    expect(recorders).toHaveLength(1);
  });

  it("downloads every kept clip, oldest first", async () => {
    const { recorder, piece, download } = mount(1);
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    for (let index = 0; index < PIECES_PER_MINUTE + 1; index += 1) {
      piece();
    }
    await settle();
    expect(await recorder.save()).toBe(2);
    const names = download.mock.calls.map(([, name]) => name as string);
    expect(names).toEqual([...names].sort());
    expect(new Set(names).size).toBe(2);
  });

  // Erasing must not leave the recorder writing into a clip that is gone:
  // the store would drop every piece, and nothing would be kept until the
  // clip's length ran out.
  it("erases what is kept and carries on in a fresh clip", async () => {
    const { recorder, recorders, piece, segments, chunks } = mount(1);
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    piece();
    await settle();
    const [erased] = [...segments.keys()];
    await recorder.erase();
    await settle();
    expect(segments.has(erased)).toBe(false);
    expect(recorders).toHaveLength(2);
    piece();
    await settle();
    const [fresh] = [...segments.keys()];
    expect(chunks.get(fresh)).toHaveLength(1);
  });

  it("deletes one finished clip without disturbing the one being recorded", async () => {
    const { recorder, recorders, piece, segments } = mount(1, 3);
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    for (let index = 0; index < PIECES_PER_MINUTE + 1; index += 1) {
      piece();
    }
    await settle();
    const [finished, current] = [...segments.keys()].sort((a, b) => a - b);
    await recorder.erase(finished);
    expect([...segments.keys()]).toEqual([current]);
    expect(recorders).toHaveLength(2);
    expect(recorder.getSnapshot().status).toBe("recording");
  });

  // Same hazard as erasing everything: pieces handed to a clip that is gone
  // are dropped, so nothing would be kept until its length ran out.
  it("starts a fresh clip when the one deleted is the one being recorded", async () => {
    const { recorder, recorders, piece, segments, chunks } = mount(1);
    recorder.setEnabled(true);
    recorder.setStream(fakeStream().stream);
    piece();
    await settle();
    const [current] = [...segments.keys()];
    await recorder.erase(current);
    expect(recorders).toHaveLength(2);
    piece();
    await settle();
    expect(segments.has(current)).toBe(false);
    expect([...chunks.values()].flat()).toHaveLength(1);
  });
});
