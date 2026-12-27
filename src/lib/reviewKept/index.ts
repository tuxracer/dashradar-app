import { isString } from "remeda";
import { REVIEW_KEPT_KEY_PREFIX } from "./consts";

export * from "./consts";

/**
 * The ids of the project images someone reviewed and chose to keep, so a
 * review picked up later starts where the last one stopped. Kept on this
 * device only; a list that cannot be read is an empty one.
 */
export const readKept = (project: string): Set<string> => {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(REVIEW_KEPT_KEY_PREFIX + project) ?? "[]",
    );
    return new Set(Array.isArray(stored) ? stored.filter(isString) : []);
  } catch {
    return new Set();
  }
};

/** Stores the kept ids. A write that fails only costs the memory of them. */
export const writeKept = (project: string, kept: ReadonlySet<string>): void => {
  try {
    window.localStorage.setItem(
      REVIEW_KEPT_KEY_PREFIX + project,
      JSON.stringify([...kept]),
    );
  } catch {
    // Storage full or unavailable: the review still works for this visit.
  }
};
