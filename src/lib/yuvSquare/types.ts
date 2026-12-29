/** I420: three planes. NV12: luma, then one plane of U and V interleaved. */
export type YuvFormat = "I420" | "NV12";

/** Which standard's weights turn the frame's Y, U and V into red, green and blue. */
export type YuvMatrix = "bt601" | "bt709";

/** A square of a camera frame as the camera delivers it, before any color math. */
export type YuvSquare = {
  data: Uint8Array;
  /** Where each plane starts in `data` and how many bytes one of its rows spans. */
  layout: readonly { offset: number; stride: number }[];
  format: YuvFormat;
  /** Edge of the square in luma pixels. Even, since chroma is half its size. */
  side: number;
  matrix: YuvMatrix;
  /** Whether Y runs 0 to 255, or the broadcast range of 16 to 235. */
  fullRange: boolean;
};

/**
 * A faster way to add a plane's samples into cells, for planes it holds in
 * its own memory. Everything it returns is exactly what the plain loop would.
 */
export type YuvAccelerator = {
  /**
   * A buffer of at least `bytes` to copy a frame into. Valid until the next
   * call, which may move it.
   */
  planes: (bytes: number) => Uint8Array<ArrayBuffer>;
  /**
   * The sum of each cell of one plane inside the buffer `planes` returned, or
   * undefined for a plane it cannot take. Valid until the next call.
   */
  sum: (
    data: Uint8Array,
    offset: number,
    stride: number,
    side: number,
    starts: Uint32Array,
  ) => Uint32Array | undefined;
};
