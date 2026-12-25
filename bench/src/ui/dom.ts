type Child = Node | string | undefined | false;

/** Build an element: a class string, then text or child nodes. */
export const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  ...children: Child[]
): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tag);
  if (className) {
    element.className = className;
  }
  for (const child of children) {
    if (child !== undefined && child !== false) {
      element.append(child);
    }
  }
  return element;
};

/** A term and value list, skipping rows with nothing to say. */
export const facts = (
  rows: readonly (readonly [string, Child])[],
): HTMLDListElement => {
  const list = el("dl", "facts");
  for (const [term, value] of rows) {
    if (value === undefined || value === false || value === "") {
      continue;
    }
    list.append(el("dt", "", term), el("dd", "", value));
  }
  return list;
};

export const table = (
  headers: readonly string[],
  rows: readonly (readonly Child[])[],
  wrapColumn = -1,
): HTMLElement => {
  const body = el("tbody");
  for (const row of rows) {
    body.append(
      el(
        "tr",
        "",
        ...row.map((cell, index) =>
          el("td", index === wrapColumn ? "wrap" : "", cell),
        ),
      ),
    );
  }
  return el(
    "div",
    "scroll",
    el(
      "table",
      "",
      el("thead", "", el("tr", "", ...headers.map((h) => el("th", "", h)))),
      body,
    ),
  );
};
