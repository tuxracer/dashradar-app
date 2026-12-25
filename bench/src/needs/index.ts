import { NEEDS } from "./consts";
import type { Need } from "./types";

export * from "./consts";
export * from "./types";

/** The list as shown: what is still being asked for first, then what arrived. */
export const orderedNeeds = (): Need[] => [
  ...NEEDS.filter((need) => need.status === "open"),
  ...NEEDS.filter((need) => need.status === "done"),
];
