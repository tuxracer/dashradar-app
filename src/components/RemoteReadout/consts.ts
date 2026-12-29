import type { RemoteFrameFormat } from "@/lib/remoteFrameCodec";
import type { ConnectionRoute } from "@/lib/remoteLink";

/** Each format as the breakdown names it, since two of them are WebP. */
export const FRAME_FORMAT_NAME: Record<RemoteFrameFormat, string> = {
  jpeg: "JPEG",
  webp: "WebP lossy",
  lossless: "WebP lossless",
};

/** Each route the connection can take, as the details name it. */
export const ROUTE_NAME: Record<ConnectionRoute, string> = {
  local: "direct, same network",
  internet: "direct, across the internet",
  relay: "through a relay",
};

/** Bytes in a kilobyte, for the size of a frame sent. */
export const BYTES_PER_KB = 1_000;
