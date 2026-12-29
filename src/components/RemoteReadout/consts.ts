import type { ConnectionRoute } from "@/lib/remoteLink";

/** Each route the connection can take, as the details name it. */
export const ROUTE_NAME: Record<ConnectionRoute, string> = {
  local: "direct, same network",
  internet: "direct, across the internet",
  relay: "through a relay",
};

/** Bytes in a kilobyte, for the size of a frame sent. */
export const BYTES_PER_KB = 1_000;
