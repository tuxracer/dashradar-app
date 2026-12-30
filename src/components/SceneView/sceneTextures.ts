import { CanvasTexture, SRGBColorSpace } from "three";
import { GLOW_TEXTURE_PX, RANGE_LABEL_FONT } from "./consts";

/** Paints one texture onto a 2D canvas. */
type Painter = (
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
) => void;

/**
 * A texture drawn once, on first use rather than at import, which keeps a
 * canvas out of the jsdom test path. Without a 2D context callers get undefined
 * and skip what they were drawing, rather than a hard-edged rectangle of light.
 */
const lazyTexture = (width: number, height: number, paint: Painter) => {
  let texture: CanvasTexture | undefined;
  let built = false;
  return (): CanvasTexture | undefined => {
    if (!built) {
      built = true;
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (context) {
        paint(context, width, height);
        texture = new CanvasTexture(canvas);
        texture.colorSpace = SRGBColorSpace;
      }
    }
    return texture;
  };
};

/** Fills a square with a radial falloff through the given alpha stops. */
const radial =
  (stops: readonly (readonly [number, number])[]): Painter =>
  (context, size) => {
    const half = size / 2;
    const gradient = context.createRadialGradient(
      half,
      half,
      0,
      half,
      half,
      half,
    );
    for (const [offset, alpha] of stops) {
      gradient.addColorStop(offset, `rgba(255,255,255,${alpha})`);
    }
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
  };

/**
 * A lamp's halo: a hot core and a long faint skirt. White, so a material tints
 * it to the lamp's color.
 */
export const haloTexture = lazyTexture(
  GLOW_TEXTURE_PX,
  GLOW_TEXTURE_PX,
  radial([
    [0, 1],
    [0.18, 0.6],
    [0.45, 0.16],
    [1, 0],
  ]),
);

/** A pool of light on the road: even across the middle, soft at the rim. */
export const poolTexture = lazyTexture(
  GLOW_TEXTURE_PX,
  GLOW_TEXTURE_PX,
  radial([
    [0, 1],
    [0.55, 0.55],
    [1, 0],
  ]),
);

/**
 * A lamp's smear on a wet road: brightest at the top edge, gone by the bottom,
 * and feathered to nothing along both sides.
 */
export const streakTexture = lazyTexture(32, 256, (context, width, height) => {
  const along = context.createLinearGradient(0, 0, 0, height);
  along.addColorStop(0, "rgba(255,255,255,0.9)");
  along.addColorStop(0.25, "rgba(255,255,255,0.35)");
  along.addColorStop(1, "rgba(255,255,255,0)");
  context.fillStyle = along;
  context.fillRect(0, 0, width, height);
  const across = context.createLinearGradient(0, 0, width, 0);
  across.addColorStop(0, "rgba(0,0,0,1)");
  across.addColorStop(0.5, "rgba(0,0,0,0)");
  across.addColorStop(1, "rgba(0,0,0,1)");
  context.globalCompositeOperation = "destination-out";
  context.fillStyle = across;
  context.fillRect(0, 0, width, height);
});

/** Glow along the horizon: brightest at the bottom edge, gone by the top. */
export const horizonTexture = lazyTexture(8, 256, (context, width, height) => {
  const gradient = context.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, "rgba(255,255,255,0)");
  gradient.addColorStop(0.7, "rgba(255,255,255,0.35)");
  gradient.addColorStop(1, "rgba(255,255,255,1)");
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);
});

/**
 * A short piece of text as a texture, for the range labels. Its own texture per
 * call, so whoever asks for one disposes of it.
 */
export const textTexture = (
  text: string,
  color: string,
): CanvasTexture | undefined => {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 96;
  const context = canvas.getContext("2d");
  if (!context) {
    return undefined;
  }
  context.font = RANGE_LABEL_FONT;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillStyle = color;
  context.fillText(text, canvas.width / 2, canvas.height / 2 + 4);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
};

const tagTextures = new Map<string, CanvasTexture>();

/**
 * The texture for a score tag, drawn once per distinct text and kept. A fast
 * detector changes a glyph's score many times a second, and there are only a
 * hundred and one percentages to draw. Ask only once the HUD font has loaded.
 */
export const tagTexture = (
  text: string,
  color: string,
): CanvasTexture | undefined => {
  const cached = tagTextures.get(text);
  if (cached) {
    return cached;
  }
  const texture = textTexture(text, color);
  if (texture) {
    tagTextures.set(text, texture);
  }
  return texture;
};
