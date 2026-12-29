import type { RemoteFrameFormat } from "@/lib/remoteFrameCodec";
import type {
  ConnectionRoute,
  RemoteLinkFailure,
  RemoteLinkStep,
} from "@/lib/remoteLink";

/** The frame format picker's segments, in display order. */
export const FRAME_FORMAT_OPTIONS: readonly {
  format: RemoteFrameFormat;
  label: string;
}[] = [
  { format: "jpeg", label: "JPEG" },
  { format: "webp", label: "WEBP" },
  { format: "lossless", label: "LOSSLESS" },
];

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

/** Bytes in a kilobyte, for the size of the last frame sent. */
export const BYTES_PER_KB = 1_000;

/** Asked before the pairing is forgotten, since pairing again needs the computer. */
export const UNPAIR_CONFIRM_MESSAGE = "Forget the paired computer?";

/** The link's stages in order, as the screen lists them. */
export const LINK_STAGES: readonly string[] = [
  "Find the computer",
  "Connect to it",
  "Load the model there",
];

/** The one-line answer to "what is it doing" for each step. */
export const STEP_HEADLINE: Record<RemoteLinkStep, string> = {
  off: "Remote scanning is off",
  searching: "Looking for the computer",
  connecting: "Connecting to the computer",
  loading: "The computer is loading the model",
  ready: "Scanning on the computer",
  failed: "Could not link to the computer",
};

/** Which stage a failure stopped at, and what to do about it. */
export const FAILURE_HELP: Record<
  RemoteLinkFailure,
  { stage: number; text: string }
> = {
  relay: {
    stage: 0,
    text: "The pairing service could not be reached. Check that this phone is online.",
  },
  connect: {
    stage: 1,
    text: "The computer was found, but the two could not open a connection. On the same Wi-Fi, check that the computer's browser may use the local network and that neither side is on a VPN. Across the internet, this needs a relay that is not set up yet.",
  },
  host: {
    stage: 2,
    text: "The computer could not load or run the model. Its screen says why.",
  },
};
