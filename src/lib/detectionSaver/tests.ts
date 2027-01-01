import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DETECTION_SAVE_MIN_INTERVAL_MS,
  JPEG_SEGMENT_MAX_PAYLOAD_BYTES,
  XMP_SEGMENT_HEADER,
} from "./consts";
import {
  buildXmpPacket,
  createDetectionSaver,
  embedXmp,
  savedFileName,
} from "./index";
import type { SavedCapture, DetectionCapture } from "./types";

const SOI = [0xff, 0xd8];
/** A JFIF header segment: marker, a length of 16, and 14 bytes of body. */
const JFIF = [0xff, 0xe0, 0x00, 0x10, ...Array<number>(14).fill(0x4a)];
/** Stand-in for the rest of the file, starting at a quantization table. */
const REST = [0xff, 0xdb, 0x01, 0x02, 0x03];

const jpeg = (...parts: number[][]) =>
  new Blob([new Uint8Array(parts.flat())], { type: "image/jpeg" });

const bytesOf = async (blob: Blob) => [
  ...new Uint8Array(await blob.arrayBuffer()),
];

const capture = (
  detections: DetectionCapture["detections"] = [
    {
      label: "police",
      score: 0.8,
      box: { xmin: 0.4, ymin: 0.5, xmax: 0.6, ymax: 0.8 },
    },
  ],
): DetectionCapture => ({
  trigger: "detection",
  image: jpeg(SOI, JFIF, REST),
  confidenceThreshold: 0.7,
  model: "test-model",
  detections,
});

describe("embedXmp", () => {
  it("adds the packet after the JFIF header and leaves every other byte alone", async () => {
    const out = await bytesOf(await embedXmp(jpeg(SOI, JFIF, REST), "<x/>"));
    const payload = [...new TextEncoder().encode(`${XMP_SEGMENT_HEADER}<x/>`)];
    expect(out).toEqual([
      ...SOI,
      ...JFIF,
      0xff,
      0xe1,
      // The length counts its own two bytes, so a reader that skips by it
      // lands exactly on the next marker.
      (payload.length + 2) >> 8,
      (payload.length + 2) & 0xff,
      ...payload,
      ...REST,
    ]);
  });

  it("adds the packet straight after the start marker when there is no JFIF header", async () => {
    const out = await bytesOf(await embedXmp(jpeg(SOI, REST), "<x/>"));
    expect(out.slice(0, 4)).toEqual([...SOI, 0xff, 0xe1]);
    expect(out.slice(-REST.length)).toEqual(REST);
  });

  it("returns the image untouched when the packet cannot fit one segment", async () => {
    const image = jpeg(SOI, JFIF, REST);
    const out = await embedXmp(
      image,
      "x".repeat(JPEG_SEGMENT_MAX_PAYLOAD_BYTES),
    );
    expect(out).toBe(image);
  });
});

describe("buildXmpPacket", () => {
  // 0.6 - 0.4 and 0.8 - 0.5 are not 0.2 and 0.3 in floating point.
  it("writes each box as a corner plus a size, free of float noise", () => {
    const packet = buildXmpPacket(capture(), new Date());
    expect(packet).toContain("<Iptc4xmpExt:rbX>0.4</Iptc4xmpExt:rbX>");
    expect(packet).toContain("<Iptc4xmpExt:rbY>0.5</Iptc4xmpExt:rbY>");
    expect(packet).toContain("<Iptc4xmpExt:rbW>0.2</Iptc4xmpExt:rbW>");
    expect(packet).toContain("<Iptc4xmpExt:rbH>0.3</Iptc4xmpExt:rbH>");
  });

  it("stays well-formed XML whatever a model names its classes", () => {
    const packet = buildXmpPacket(
      capture([
        {
          label: `a<b & "c"`,
          score: 0.9,
          box: { xmin: 0, ymin: 0, xmax: 1, ymax: 1 },
        },
      ]),
      new Date(),
    );
    const parsed = new DOMParser().parseFromString(
      // The processing-instruction wrapper carries a BOM, which is not XML.
      packet.replace(/<\?xpacket[^>]*\?>/g, ""),
      "application/xml",
    );
    expect(parsed.querySelector("parsererror")).toBeNull();
    expect(parsed.documentElement.textContent).toContain(`a<b & "c"`);
  });
});

describe("createDetectionSaver", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const saver = () => {
    const download = vi.fn<(blob: Blob, name: string) => void>();
    return { ...createDetectionSaver({ download }), download };
  };

  it("downloads one image carrying the detections", async () => {
    const { save, download } = saver();
    save(capture());
    await vi.waitFor(() => {
      expect(download).toHaveBeenCalledTimes(1);
    });
    const text = new TextDecoder("latin1").decode(
      await download.mock.calls[0][0].arrayBuffer(),
    );
    expect(text).toContain("police");
  });

  it("drops captures that arrive before the interval has passed", async () => {
    const { save, due, download } = saver();
    expect(due()).toBe(true);
    save(capture());
    expect(due()).toBe(false);
    vi.advanceTimersByTime(DETECTION_SAVE_MIN_INTERVAL_MS - 1);
    save(capture());
    vi.advanceTimersByTime(1);
    expect(due()).toBe(true);
    save(capture());
    await vi.waitFor(() => {
      expect(download).toHaveBeenCalledTimes(2);
    });
  });

  const SQUARES = [
    { x: 0.28, y: 0.5 },
    { x: 0.72, y: 0.5 },
  ];

  it("offers a hand-saved frame to the uploader once per square of the sweep", async () => {
    const download = vi.fn<(blob: Blob, name: string) => void>();
    const upload = vi.fn<(saved: SavedCapture) => boolean>(() => true);
    const { saveNow } = createDetectionSaver({ download, upload });
    saveNow({ ...capture([]), trigger: "manual" }, SQUARES);
    await vi.waitFor(() => {
      expect(upload).toHaveBeenCalledTimes(2);
    });
    const offered = upload.mock.calls.map(([saved]) => saved);
    expect(offered.map(({ capture: { center } }) => center)).toEqual(SQUARES);
    // Told apart by name, since both come from one instant.
    expect(new Set(offered.map(({ name }) => name)).size).toBe(2);
    expect(download).not.toHaveBeenCalled();
  });

  it("downloads a hand-saved frame once, whole, when no uploader takes it", async () => {
    const download = vi.fn<(blob: Blob, name: string) => void>();
    const { saveNow } = createDetectionSaver({ download, upload: () => false });
    saveNow({ ...capture([]), trigger: "manual" }, SQUARES);
    await vi.waitFor(() => {
      expect(download).toHaveBeenCalledTimes(1);
    });
  });

  it("saves a frame taken by hand at once, even one with nothing detected in it", async () => {
    const { save, saveNow, due, download } = saver();
    save(capture());
    saveNow({ ...capture([]), trigger: "manual" });
    await vi.waitFor(() => {
      expect(download).toHaveBeenCalledTimes(2);
    });
    // Told apart by name, since these are the ones to label from scratch.
    expect(download.mock.calls[1][1]).toMatch(/-manual\.jpg$/);
    expect(download.mock.calls[0][1]).not.toMatch(/manual/);
    // And it does not push back the detector's own next save.
    vi.advanceTimersByTime(DETECTION_SAVE_MIN_INTERVAL_MS);
    expect(due()).toBe(true);
  });

  it("saves a rejected look with nothing detected in it, named for what it is", async () => {
    const { save, download } = saver();
    save({ ...capture([]), trigger: "rejected", side: 512 });
    await vi.waitFor(() => {
      expect(download).toHaveBeenCalledTimes(1);
    });
    expect(download.mock.calls[0][1]).toMatch(/-rejected-zoomed\.jpg$/);
  });

  it("spaces rejected looks apart without holding back a detection", async () => {
    const { save, due, download } = saver();
    const rejected = { ...capture([]), trigger: "rejected" as const };
    save(rejected);
    expect(due("rejected")).toBe(false);
    // A second one inside the interval is dropped, and a detection is not.
    save(rejected);
    expect(due()).toBe(true);
    save(capture());
    await vi.waitFor(() => {
      expect(download).toHaveBeenCalledTimes(2);
    });
    vi.advanceTimersByTime(DETECTION_SAVE_MIN_INTERVAL_MS);
    expect(due("rejected")).toBe(true);
  });

  it("neither saves nor starts the interval for a frame with no detections", async () => {
    const { save, due, download } = saver();
    save(capture([]));
    await vi.advanceTimersByTimeAsync(0);
    expect(download).not.toHaveBeenCalled();
    expect(due()).toBe(true);
  });
});

describe("savedFileName", () => {
  const at = new Date(2026, 0, 5, 9, 3, 7, 4);

  it("zero-pads local time so names sort in the order they were taken", () => {
    const early = savedFileName(at, capture());
    const late = savedFileName(new Date(2026, 10, 5, 9, 3, 7, 4), capture());
    expect(early).toMatch(/-20260105-090307-004\.jpg$/);
    expect(early < late).toBe(true);
  });

  it("says when the frame came from a zoomed-in second look", () => {
    expect(savedFileName(at, { ...capture(), side: 512 })).toMatch(
      /-004-zoomed\.jpg$/,
    );
    expect(savedFileName(at, capture())).toMatch(/-004\.jpg$/);
  });
});
