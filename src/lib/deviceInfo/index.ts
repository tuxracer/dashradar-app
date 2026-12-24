import { isPlainObject, isString } from "remeda";
import { isWebKitUa } from "@/lib/browserEngine";

/**
 * Which browser a user-agent string names, without its version. Order matters:
 * every Chromium browser also says Chrome and Safari, so the specific brands
 * are tested first.
 */
const BROWSERS: readonly { name: string; token: RegExp }[] = [
  { name: "Edge", token: /Edg(?:e|A|iOS)?\// },
  { name: "Opera", token: /OPR\/|OPT\// },
  { name: "Samsung Internet", token: /SamsungBrowser\// },
  { name: "Firefox", token: /Firefox\/|FxiOS\// },
  { name: "Chrome", token: /Chrome\/|CriOS\// },
  { name: "Safari", token: /Safari\// },
];

/**
 * The browser's name only. Versions are left out on purpose: browsers freeze or
 * reduce them in the user agent to resist fingerprinting, so a version read
 * from it would look precise and be wrong. Another brand on iOS is marked as
 * WebKit, since there it is Apple's engine under a different name and performs
 * like Safari, not like its namesake.
 */
export const browserName = (userAgent: string): string => {
  const name =
    BROWSERS.find(({ token }) => token.test(userAgent))?.name ?? "unknown";
  return isWebKitUa(userAgent) && name !== "Safari" && name !== "unknown"
    ? `${name} (WebKit)`
    : name;
};

/**
 * The kind of device, from the parts of the user agent that are not frozen: the
 * platform family, never an OS version or a model. An iPad asks for desktop
 * sites by claiming to be a Mac, and a touchscreen is what gives it away.
 */
export const deviceKind = (
  userAgent: string,
  maxTouchPoints: number,
): string => {
  if (/iPhone|iPod/.test(userAgent)) {
    return "iPhone";
  }
  if (/iPad/.test(userAgent)) {
    return "iPad";
  }
  if (/Android/.test(userAgent)) {
    return "Android";
  }
  if (/Macintosh/.test(userAgent)) {
    return maxTouchPoints > 1 ? "iPad" : "Mac";
  }
  if (/CrOS/.test(userAgent)) {
    return "ChromeOS";
  }
  if (/Windows/.test(userAgent)) {
    return "Windows";
  }
  if (/Linux/.test(userAgent)) {
    return "Linux";
  }
  return "unknown";
};

/** The one part of the client hints API this module calls. */
type ClientHints = {
  getHighEntropyValues: (hints: string[]) => Promise<unknown>;
};

const isClientHints = (value: unknown): value is ClientHints =>
  typeof value === "object" &&
  value !== null &&
  "getHighEntropyValues" in value &&
  typeof value.getHighEntropyValues === "function";

/**
 * The device's model name where the browser will say it. Chromium answers
 * truthfully through client hints (its user-agent string carries a placeholder
 * instead); Safari and Firefox have no such API, so this is undefined there.
 */
export const readDeviceModel = async (): Promise<string | undefined> => {
  const hints: unknown = Reflect.get(navigator, "userAgentData");
  if (!isClientHints(hints)) {
    return undefined;
  }
  try {
    const values = await hints.getHighEntropyValues(["model"]);
    return isPlainObject(values) && isString(values.model) && values.model
      ? values.model
      : undefined;
  } catch {
    return undefined;
  }
};
