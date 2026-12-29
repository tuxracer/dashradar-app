import qrcode from "qrcode-generator";
import { QR_QUIET_ZONE } from "./consts";

export * from "./consts";

/**
 * A QR code for `text` as SVG path data: one horizontal stroke per run of dark
 * modules, quiet zone included, drawn with a stroke width of 1 in a square
 * view box of `size`. For codes that cannot be pre-rendered because what they
 * carry is minted on the device.
 */
export const qrPath = (text: string): { path: string; size: number } => {
  // Type 0 picks the smallest code that fits.
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const count = code.getModuleCount();
  const runs: string[] = [];
  for (let row = 0; row < count; row += 1) {
    let column = 0;
    while (column < count) {
      if (!code.isDark(row, column)) {
        column += 1;
        continue;
      }
      const start = column;
      while (column < count && code.isDark(row, column)) {
        column += 1;
      }
      runs.push(
        `M${start + QR_QUIET_ZONE} ${row + QR_QUIET_ZONE + 0.5}h${column - start}`,
      );
    }
  }
  return { path: runs.join(""), size: count + QR_QUIET_ZONE * 2 };
};
