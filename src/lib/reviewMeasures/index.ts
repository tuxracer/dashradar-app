import { isNumber, isPlainObject, isString } from "remeda";
import type { ProjectAnnotation } from "@/lib/roboflowUpload";
import { REVIEW_MEASURES_KEY_PREFIX } from "./consts";

export * from "./consts";

const isAnnotation = (value: unknown): value is ProjectAnnotation =>
  isPlainObject(value) &&
  isNumber(value.width) &&
  isNumber(value.height) &&
  Array.isArray(value.boxes) &&
  value.boxes.every(
    (box) =>
      isPlainObject(box) &&
      isString(box.label) &&
      isNumber(box.xmin) &&
      isNumber(box.ymin) &&
      isNumber(box.xmax) &&
      isNumber(box.ymax),
  );

/**
 * The boxes review has already read off Roboflow for a project's images, by
 * image id, so putting a later review in order asks only about images it has
 * not seen. Kept on this device only; a store that cannot be read is empty,
 * and an entry that is not a set of boxes is dropped.
 */
export const readMeasures = (
  project: string,
): Map<string, ProjectAnnotation> => {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(REVIEW_MEASURES_KEY_PREFIX + project) ?? "{}",
    );
    return new Map(
      isPlainObject(stored)
        ? Object.entries(stored).flatMap(([id, annotation]) =>
            isAnnotation(annotation) ? [[id, annotation] as const] : [],
          )
        : [],
    );
  } catch {
    return new Map();
  }
};

/** Stores the measures. A write that fails only costs asking again. */
export const writeMeasures = (
  project: string,
  measures: ReadonlyMap<string, ProjectAnnotation>,
): void => {
  try {
    window.localStorage.setItem(
      REVIEW_MEASURES_KEY_PREFIX + project,
      JSON.stringify(Object.fromEntries(measures)),
    );
  } catch {
    // Storage full or unavailable: the review still works for this visit.
  }
};
