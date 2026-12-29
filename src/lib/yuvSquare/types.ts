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
