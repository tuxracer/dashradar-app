import type { BufferGeometry } from "three";

/**
 * The meshes a glyph is drawn as. Everything that shares a material is merged
 * into one, so a glyph costs a few draw calls however many pieces it has.
 */
export type GlyphPart =
  /** Body panels that wear the object's identity color. */
  | "paint"
  /** Everything else that takes light, colored per vertex. */
  | "lit"
  /** Lamps that glow on their own, colored per vertex. */
  | "glow"
  /** The two halves of a lightbar, which the strobe recolors. */
  | "lampRed"
  | "lampBlue";

/** A point in a glyph's own space, in meters. */
export type GlyphPoint = readonly [number, number, number];

/**
 * One cross-section of a lofted body. `z`, `w`, `top` and `bottom` are fractions
 * of the body's length, width and height, so one table fits any size.
 */
export type Station = {
  z: number;
  w: number;
  top: number;
  bottom: number;
  /** Width of the bevel along the top edges, in meters. */
  bevelM?: number;
  /** How far up the side the widest point sits, as a fraction of the side. */
  shoulder?: number;
  /** Width at the top of the side as a fraction of the widest point. */
  tuck?: number;
  /** Whether the body changes color at this station. */
  split?: boolean;
};

/** A cabin: where its glass starts and ends, and how far the roof tapers in. */
export type Cabin = {
  /** Base of the windshield, front edge of the roof, rear edge of the roof,
   * and base of the rear window, as fractions of the length. */
  z: readonly [number, number, number, number];
  /** Height of the beltline as a fraction of the height. */
  belt: number;
  /** Width at the beltline and at the roof, as fractions of the width. */
  widths: readonly [number, number];
};

/** Where a lamp sits, for the glow drawn over it. */
export type LampSpot = {
  position: GlyphPoint;
  /** How wide the lamp is in meters; zero for a single round lamp. */
  widthM: number;
  color: string;
};

/** One kind of object as drawable geometry, built once and shared. */
export type GlyphModel = {
  parts: Partial<Record<GlyphPart, BufferGeometry>>;
  widthM: number;
  heightM: number;
  lengthM: number;
  /** Tail lamps, which also streak the road beneath them. */
  tailLamps: readonly LampSpot[];
  /** Lamps that only glow, such as a traffic signal's. */
  signalLamps: readonly LampSpot[];
  /** Centers of the two halves of a police lightbar. */
  lightbar?: { red: GlyphPoint; blue: GlyphPoint };
  /** Whether it stands on the road, and so is mirrored in it. */
  grounded: boolean;
};
