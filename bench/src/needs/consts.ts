import type { Need } from "./types";

/**
 * The "What I need from you" list at the top of the page. Edit this file to
 * keep it current: flip `status` to "done" as items arrive, add or drop items
 * freely. The page stamps the list with the build it shipped in.
 */
export const NEEDS: readonly Need[] = [
  {
    id: "baseline-run",
    status: "open",
    title: "One run of this page on the Pixel Fold",
    detail:
      "Tap Run benchmark, leave the page open until it finishes, then tap Copy results and paste them into the chat.",
  },
  {
    id: "node-profile",
    status: "open",
    title: "The per-node profile",
    detail:
      "Tap Run per-node profile. It takes under a minute and adds itself to the results you copy.",
  },
  {
    id: "gpu-lab",
    status: "open",
    title: "The GPU lab",
    detail:
      "Tap Run GPU lab. It times small pieces of the model on your phone's GPU and adds itself to the results.",
  },
  {
    id: "drive-frames",
    status: "open",
    title: "Drive frames the model was not trained on",
    detail:
      "Use Add photos or videos to load them from the phone before a run. They stay on the phone; only numbers go into the results.",
  },
  {
    id: "training-data",
    status: "open",
    onlyIf: "Only if we retrain",
    title: "The training data",
    detail:
      "A different model at the same 512x512 input has to be trained on the images and labels the current one was.",
  },
  {
    id: "gpu-key",
    status: "open",
    onlyIf: "Only if we retrain",
    title: "A GPU rental key",
    detail: "Training needs a rented GPU for a few hours.",
  },
];
