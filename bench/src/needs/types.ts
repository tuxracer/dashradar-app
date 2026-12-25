export type NeedStatus = "open" | "done";

/** One thing the page's owner is being asked for. */
export type Need = {
  id: string;
  status: NeedStatus;
  /** The ask, in a few words. */
  title: string;
  /** How to do it, in a sentence or two. */
  detail: string;
  /** Set for asks that only apply on one route, shown as a tag. */
  onlyIf?: string;
};
