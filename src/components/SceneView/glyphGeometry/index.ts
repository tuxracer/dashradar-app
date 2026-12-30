import {
  BoxGeometry,
  BufferGeometry,
  CapsuleGeometry,
  Color,
  CylinderGeometry,
  Euler,
  Float32BufferAttribute,
  Matrix4,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { PlacedKind } from "@/lib/scenePlacement";
import {
  BUS_PILLARS,
  BUS_STATIONS,
  CARGO_COLOR,
  GLASS_COLOR,
  GLYPH_SIZES,
  HEAD_LAMP_COLOR,
  HEAVY_BODY_COLOR,
  HUB_COLOR,
  PERSON_COLOR,
  POLICE_BODY_COLOR,
  POLICE_PANEL_COLOR,
  SEDAN_CABIN,
  SEDAN_STATIONS,
  SIGNAL_LAMP_COLORS,
  SUV_CABIN,
  SUV_STATIONS,
  TAIL_LAMP_COLOR,
  TIRE_COLOR,
  TRIM_COLOR,
  TRUCK_CAB_HEIGHT,
  TRUCK_CAB_STATIONS,
  TRUCK_CABIN,
  WHEEL_SEGMENTS,
} from "./consts";
import type {
  Cabin,
  GlyphModel,
  GlyphPart,
  GlyphPoint,
  LampSpot,
  Station,
} from "./types";

export * from "./consts";
export type * from "./types";

/** One piece of a glyph before merging: which mesh it joins, and its color. */
type Piece = { part: GlyphPart; color?: string; geometry: BufferGeometry };

/** Width, height and length of a body in meters. */
type Dims = { w: number; h: number; l: number };

const vec = (x: number, y: number, z: number) => new Vector3(x, y, z);

/**
 * Collects triangles wound counter-clockwise as seen from outside. Vertices are
 * not shared, so every face gets its own normal and the body shades faceted.
 */
const createTriangles = () => {
  const positions: number[] = [];
  const triangle = (a: Vector3, b: Vector3, c: Vector3) => {
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  };
  const quad = (a: Vector3, b: Vector3, c: Vector3, d: Vector3) => {
    triangle(a, b, c);
    triangle(a, c, d);
  };
  const geometry = (): BufferGeometry => {
    const built = new BufferGeometry();
    built.setAttribute("position", new Float32BufferAttribute(positions, 3));
    built.computeVertexNormals();
    return built;
  };
  return { triangle, quad, geometry };
};

/**
 * Strips a stock geometry down to unshared positions and normals, which is the
 * one layout every piece has to have before they can be merged.
 */
const plain = (geometry: BufferGeometry, matrix?: Matrix4): BufferGeometry => {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  flat.deleteAttribute("uv");
  if (matrix) {
    flat.applyMatrix4(matrix);
  }
  return flat;
};

const placed = (
  position: Vector3,
  rotation: readonly [number, number, number] = [0, 0, 0],
  scale: readonly [number, number, number] = [1, 1, 1],
) =>
  new Matrix4().compose(
    position,
    new Quaternion().setFromEuler(new Euler(...rotation)),
    vec(...scale),
  );

const box = (
  size: readonly [number, number, number],
  center: readonly [number, number, number],
  tiltX = 0,
) => plain(new BoxGeometry(...size), placed(vec(...center), [tiltX, 0, 0]));

/**
 * One cross-section of a body, counter-clockwise as seen from behind: up the
 * right side, across the roof, down the left.
 */
const ring = (station: Station, { w, h, l }: Dims): Vector3[] => {
  const half = (station.w * w) / 2;
  const bottom = station.bottom * h;
  const top = station.top * h;
  const shoulder = bottom + (top - bottom) * (station.shoulder ?? 0.5);
  const bevel = station.bevelM ?? 0.08;
  const tucked = half * (station.tuck ?? 0.955);
  const z = station.z * l;
  const right: (readonly [number, number])[] = [
    [half * 0.93, bottom],
    [half, shoulder],
    [tucked, top - bevel],
    [tucked - bevel, top],
  ];
  return [
    ...right.map(([x, y]) => vec(x, y, z)),
    ...[...right].reverse().map(([x, y]) => vec(-x, y, z)),
  ];
};

/**
 * Lofts a skin over a row of stations and caps both ends. A station marked
 * `split` ends one piece and starts the next, each taking the next color.
 */
const hull = (
  stations: readonly Station[],
  dims: Dims,
  part: GlyphPart,
  colors: readonly (string | undefined)[],
): Piece[] => {
  const rings = stations.map((station) => ring(station, dims));
  const count = rings[0].length;
  const pieces: Piece[] = [];
  let triangles = createTriangles();
  const close = () => {
    pieces.push({
      part,
      color: colors[Math.min(pieces.length, colors.length - 1)],
      geometry: triangles.geometry(),
    });
    triangles = createTriangles();
  };
  const cap = (points: Vector3[], front: boolean) => {
    for (let j = 1; j < count - 1; j += 1) {
      if (front) {
        triangles.triangle(points[0], points[j + 1], points[j]);
      } else {
        triangles.triangle(points[0], points[j], points[j + 1]);
      }
    }
  };
  cap(rings[0], true);
  for (let i = 0; i < rings.length - 1; i += 1) {
    const near = rings[i];
    const far = rings[i + 1];
    for (let j = 0; j < count; j += 1) {
      const k = (j + 1) % count;
      triangles.quad(near[j], near[k], far[k], far[j]);
    }
    if (stations[i + 1].split && i + 1 < rings.length - 1) {
      close();
    }
  }
  cap(rings[rings.length - 1], false);
  close();
  return pieces;
};

/**
 * A cabin: a shell tapering from the beltline to the roof, with a pane of glass
 * inset on each of its four sides, which is what leaves pillars and a roof.
 */
const cabin = (
  shape: Cabin,
  { w, h, l }: Dims,
  shell: { part: GlyphPart; color?: string },
): Piece[] => {
  const base = shape.belt * h - 0.03;
  const [z1, z2, z3, z4] = shape.z.map((z) => z * l);
  const wide = (shape.widths[0] * w) / 2;
  const narrow = (shape.widths[1] * w) / 2;
  const frontLeft = vec(-wide, base, z1);
  const frontRight = vec(wide, base, z1);
  const rearRight = vec(wide, base, z4);
  const rearLeft = vec(-wide, base, z4);
  const roofFrontLeft = vec(-narrow, h, z2);
  const roofFrontRight = vec(narrow, h, z2);
  const roofRearRight = vec(narrow, h, z3);
  const roofRearLeft = vec(-narrow, h, z3);
  const sides = [
    [frontRight, roofFrontRight, roofRearRight, rearRight],
    [frontLeft, rearLeft, roofRearLeft, roofFrontLeft],
    [frontLeft, roofFrontLeft, roofFrontRight, frontRight],
    [rearRight, roofRearRight, roofRearLeft, rearLeft],
  ] as const;
  const shellTriangles = createTriangles();
  const glassTriangles = createTriangles();
  shellTriangles.quad(
    roofFrontLeft,
    roofRearLeft,
    roofRearRight,
    roofFrontRight,
  );
  for (const side of sides) {
    shellTriangles.quad(...side);
    const center = side
      .reduce((sum, point) => sum.add(point), vec(0, 0, 0))
      .multiplyScalar(0.25);
    const normal = side[1]
      .clone()
      .sub(side[0])
      .cross(side[2].clone().sub(side[0]))
      .normalize();
    const [a, b, c, d] = side.map((point) => {
      const offset = point.clone().sub(center);
      offset.set(offset.x * 0.86, offset.y * 0.72, offset.z * 0.86);
      // Proud of the shell by a hair, so the two never fight for one depth.
      return center
        .clone()
        .add(offset)
        .addScaledVector(normal, 0.012)
        .add(vec(0, -0.02, 0));
    });
    glassTriangles.quad(a, b, c, d);
  }
  return [
    { ...shell, geometry: shellTriangles.geometry() },
    { part: "lit", color: GLASS_COLOR, geometry: glassTriangles.geometry() },
  ];
};

/** A road wheel standing on the ground: a tire and a lighter hub. */
const wheel = (
  radius: number,
  tread: number,
  x: number,
  z: number,
): Piece[] => {
  const turned = placed(vec(x, radius, z), [0, 0, Math.PI / 2]);
  return [
    {
      part: "lit",
      color: TIRE_COLOR,
      geometry: plain(
        new CylinderGeometry(radius, radius, tread, WHEEL_SEGMENTS),
        turned,
      ),
    },
    {
      part: "lit",
      color: HUB_COLOR,
      geometry: plain(
        new CylinderGeometry(radius * 0.56, radius * 0.56, tread + 0.03, 14),
        turned,
      ),
    },
  ];
};

const between = (from: Vector3, to: Vector3, axis: Vector3) =>
  new Matrix4().compose(
    from.clone().add(to).multiplyScalar(0.5),
    new Quaternion().setFromUnitVectors(axis, to.clone().sub(from).normalize()),
    vec(1, 1, 1),
  );

/** A square bar between two points, for frames and forks. */
const bar = (from: Vector3, to: Vector3, thickness: number) =>
  plain(
    new BoxGeometry(thickness, thickness, from.distanceTo(to)),
    between(from, to, vec(0, 0, 1)),
  );

/** A rounded limb between two points. */
const limb = (from: Vector3, to: Vector3, radius: number) =>
  plain(
    new CapsuleGeometry(radius, from.distanceTo(to), 3, 10),
    between(from, to, vec(0, 1, 0)),
  );

/** Someone seated on two wheels, leaning toward the bars. */
const rider = (
  seat: Vector3,
  lean: number,
  hands: readonly [number, number],
): Piece[] => {
  const neck = seat
    .clone()
    .add(vec(0, 0.52 * Math.cos(lean), -0.52 * Math.sin(lean)));
  const head = neck.clone().add(vec(0, 0.17, -0.04));
  const geometries = [
    limb(seat, neck, 0.15).scale(1.15, 1, 1),
    plain(new SphereGeometry(0.125, 14, 10), placed(head)),
    ...[-1, 1].flatMap((side) => [
      limb(
        neck.clone().add(vec(side * 0.19, -0.06, 0)),
        vec(side * 0.24, hands[0], hands[1]),
        0.05,
      ),
      limb(
        seat.clone().add(vec(side * 0.11, 0, 0)),
        seat.clone().add(vec(side * 0.15, -0.42, -0.3)),
        0.07,
      ),
    ]),
  ];
  return geometries.map((geometry) => ({
    part: "lit",
    color: PERSON_COLOR,
    geometry,
  }));
};

/** What a builder hands back before its pieces are merged and shifted. */
type Draft = Omit<
  GlyphModel,
  "parts" | "widthM" | "heightM" | "lengthM" | "grounded"
> & {
  pieces: Piece[];
};

const car = ({ w, h, l }: Dims, police: boolean): Draft => {
  const dims = { w, h, l };
  const radius = police ? 0.39 : 0.33;
  const tread = 0.25;
  const wheelX = w / 2 - tread / 2 + 0.025;
  const tailY = (police ? 0.5 : 0.48) * h;
  const shell = police
    ? ({ part: "lit", color: POLICE_PANEL_COLOR } as const)
    : ({ part: "paint" } as const);
  const pieces: Piece[] = [
    ...(police
      ? hull(SUV_STATIONS, dims, "lit", [
          POLICE_BODY_COLOR,
          POLICE_PANEL_COLOR,
          POLICE_BODY_COLOR,
        ])
      : hull(SEDAN_STATIONS, dims, "paint", [undefined])),
    ...cabin(police ? SUV_CABIN : SEDAN_CABIN, dims, shell),
    ...[-1, 1].flatMap((side) =>
      [-1, 1].flatMap((end) =>
        wheel(radius, tread, side * wheelX, end * 0.3 * l),
      ),
    ),
    {
      part: "glow",
      color: TAIL_LAMP_COLOR,
      geometry: box([w * 0.76, 0.075, 0.06], [0, tailY, l / 2 - 0.005]),
    },
    ...[-1, 1].map(
      (side): Piece => ({
        part: "glow",
        color: HEAD_LAMP_COLOR,
        geometry: box(
          [w * 0.2, 0.07, 0.06],
          [side * w * 0.29, 0.38 * h, -l / 2 + 0.01],
        ),
      }),
    ),
  ];
  const tailLamps: LampSpot[] = [
    { position: [0, tailY, l / 2], widthM: w * 0.6, color: TAIL_LAMP_COLOR },
  ];
  if (!police) {
    return { pieces, tailLamps, signalLamps: [] };
  }
  const barZ = 0.06 * l;
  const barY = h + 0.03;
  pieces.push(
    {
      part: "lit",
      color: TRIM_COLOR,
      geometry: box([w * 0.66, 0.07, 0.34], [0, barY, barZ]),
    },
    {
      part: "lampRed",
      geometry: box([w * 0.3, 0.12, 0.28], [-w * 0.16, barY + 0.09, barZ]),
    },
    {
      part: "lampBlue",
      geometry: box([w * 0.3, 0.12, 0.28], [w * 0.16, barY + 0.09, barZ]),
    },
  );
  return {
    pieces,
    tailLamps,
    signalLamps: [],
    lightbar: {
      red: [-w * 0.16, barY + 0.1, barZ],
      blue: [w * 0.16, barY + 0.1, barZ],
    },
  };
};

/** A pair of small tail lamps at the corners of a tall rear face. */
const cornerLamps = (
  size: readonly [number, number, number],
  x: number,
  y: number,
  z: number,
): { pieces: Piece[]; tailLamps: LampSpot[] } => ({
  pieces: [-1, 1].map((side) => ({
    part: "glow",
    color: TAIL_LAMP_COLOR,
    geometry: box(size, [side * x, y, z]),
  })),
  tailLamps: [-1, 1].map((side) => ({
    position: [side * x, y, z],
    widthM: 0,
    color: TAIL_LAMP_COLOR,
  })),
});

const truck = ({ w, h, l }: Dims): Draft => {
  const cabDims = { w, h: h * TRUCK_CAB_HEIGHT, l };
  const wheelX = w / 2 - 0.13;
  const boxFront = -0.14 * l;
  const boxLength = l / 2 - boxFront;
  const floor = 0.62;
  const lamps = cornerLamps([0.16, 0.3, 0.05], w / 2 - 0.14, 0.82, l / 2);
  const lit = (color: string, geometry: BufferGeometry): Piece => ({
    part: "lit",
    color,
    geometry,
  });
  return {
    pieces: [
      ...hull(TRUCK_CAB_STATIONS, { w, h, l }, "lit", [HEAVY_BODY_COLOR]),
      ...cabin(TRUCK_CABIN, cabDims, { part: "lit", color: HEAVY_BODY_COLOR }),
      lit(
        CARGO_COLOR,
        box(
          [w, h - floor, boxLength],
          [0, floor + (h - floor) / 2, boxFront + boxLength / 2],
        ),
      ),
      lit(TRIM_COLOR, box([w * 0.72, 0.22, l * 0.86], [0, 0.5, 0.04 * l])),
      // The seam between the rear doors, which is what makes it a truck's back.
      lit(
        TRIM_COLOR,
        box([0.03, h - 0.8, 0.02], [0, 0.7 + (h - 0.8) / 2, l / 2 + 0.005]),
      ),
      ...[-1, 1].flatMap((side) => [
        ...wheel(0.46, 0.26, side * wheelX, -0.33 * l),
        ...wheel(0.46, 0.3, side * (wheelX - 0.03), 0.27 * l),
      ]),
      ...lamps.pieces,
    ],
    tailLamps: lamps.tailLamps,
    signalLamps: [],
  };
};

const bus = ({ w, h, l }: Dims): Draft => {
  const wheelX = w / 2 - 0.15;
  const bandY = 0.66 * h;
  const bandHeight = 0.26 * h;
  const lamps = cornerLamps([0.14, 0.5, 0.05], w / 2 - 0.2, 0.36 * h, l / 2);
  const lit = (color: string, geometry: BufferGeometry): Piece => ({
    part: "lit",
    color,
    geometry,
  });
  return {
    pieces: [
      ...hull(BUS_STATIONS, { w, h, l }, "lit", [HEAVY_BODY_COLOR]),
      ...[-1, 1].map((side) =>
        lit(
          GLASS_COLOR,
          box([0.04, bandHeight, l * 0.9], [side * (w / 2 - 0.012), bandY, 0]),
        ),
      ),
      lit(
        GLASS_COLOR,
        box(
          [w * 0.84, bandHeight * 1.25, 0.04],
          [0, bandY - 0.02 * h, -l / 2 - 0.004],
        ),
      ),
      lit(
        GLASS_COLOR,
        box(
          [w * 0.78, bandHeight * 0.8, 0.04],
          [0, bandY + 0.03 * h, l / 2 + 0.004],
        ),
      ),
      lit(TRIM_COLOR, box([w * 0.6, 0.2, l * 0.22], [0, h + 0.08, 0.2 * l])),
      ...Array.from({ length: BUS_PILLARS }, (_, index) =>
        [-1, 1].map((side) =>
          lit(
            HEAVY_BODY_COLOR,
            box(
              [0.05, bandHeight, 0.09],
              [side * (w / 2 - 0.01), bandY, (-0.39 + index * 0.13) * l],
            ),
          ),
        ),
      ).flat(),
      ...[-1, 1].flatMap((side) => [
        ...wheel(0.5, 0.3, side * wheelX, -0.32 * l),
        ...wheel(0.5, 0.3, side * wheelX, 0.3 * l),
      ]),
      ...lamps.pieces,
    ],
    tailLamps: lamps.tailLamps,
    signalLamps: [],
  };
};

const motorcycle = ({ l }: Dims): Draft => {
  const radius = 0.31;
  const front = -0.34 * l;
  const rear = 0.34 * l;
  const lit = (color: string, geometry: BufferGeometry): Piece => ({
    part: "lit",
    color,
    geometry,
  });
  return {
    pieces: [
      ...wheel(radius, 0.14, 0, front),
      ...wheel(radius, 0.17, 0, rear),
      lit(HEAVY_BODY_COLOR, box([0.3, 0.3, 0.62], [0, 0.66, -0.1], -0.12)),
      lit(TRIM_COLOR, box([0.26, 0.3, 0.5], [0, 0.42, 0.02])),
      lit(HEAVY_BODY_COLOR, box([0.26, 0.12, 0.62], [0, 0.78, 0.36], 0.2)),
      lit(
        TRIM_COLOR,
        bar(vec(0, radius, front), vec(0, 0.95, front + 0.26), 0.07),
      ),
      lit(TRIM_COLOR, box([0.7, 0.05, 0.05], [0, 0.98, front + 0.28])),
      {
        part: "glow",
        color: TAIL_LAMP_COLOR,
        geometry: box([0.16, 0.06, 0.04], [0, 0.83, rear + 0.02]),
      },
      ...rider(vec(0, 0.82, 0.18), 0.42, [0.98, front + 0.3]),
    ],
    tailLamps: [
      { position: [0, 0.83, rear + 0.02], widthM: 0, color: TAIL_LAMP_COLOR },
    ],
    signalLamps: [],
  };
};

const bicycle = ({ l }: Dims): Draft => {
  const radius = 0.34;
  const front = -0.32 * l;
  const rear = 0.32 * l;
  const crank = vec(0, 0.3, 0.04);
  const saddle = vec(0, 0.92, 0.18);
  const stem = vec(0, 0.9, front + 0.16);
  const frame = (geometry: BufferGeometry): Piece => ({
    part: "lit",
    color: TRIM_COLOR,
    geometry,
  });
  const tire = (z: number): Piece => ({
    part: "lit",
    color: TIRE_COLOR,
    geometry: plain(
      new TorusGeometry(radius - 0.022, 0.022, 6, 24),
      placed(vec(0, radius, z), [0, Math.PI / 2, 0]),
    ),
  });
  return {
    pieces: [
      tire(front),
      tire(rear),
      frame(bar(crank, saddle, 0.035)),
      frame(bar(saddle.clone().add(vec(0, -0.1, 0)), stem, 0.035)),
      frame(bar(crank, stem.clone().add(vec(0, -0.12, 0)), 0.035)),
      frame(bar(crank, vec(0, radius, rear), 0.03)),
      frame(
        bar(saddle.clone().add(vec(0, -0.12, 0)), vec(0, radius, rear), 0.03),
      ),
      frame(bar(stem, vec(0, radius, front), 0.03)),
      frame(box([0.44, 0.03, 0.03], [0, 0.98, front + 0.16])),
      ...rider(vec(0, 0.96, 0.18), 0.5, [1, front + 0.18]),
    ],
    tailLamps: [],
    signalLamps: [],
  };
};

const person = (): Draft => {
  const geometries = [
    ...[-1, 1].flatMap((side) => [
      limb(vec(side * 0.095, 0.1, 0), vec(side * 0.1, 0.86, 0), 0.075),
      limb(vec(side * 0.24, 1.38, 0), vec(side * 0.275, 0.86, 0.02), 0.052),
    ]),
    // Shoulders wider than the waist is most of what separates a torso from a
    // post at these ranges.
    plain(
      new CylinderGeometry(0.2, 0.15, 0.62, 12),
      placed(vec(0, 1.14, 0), [0, 0, 0], [1, 1, 0.62]),
    ),
    plain(new SphereGeometry(0.12, 14, 10), placed(vec(0, 1.62, 0))),
  ];
  return {
    pieces: geometries.map((geometry) => ({
      part: "lit",
      color: PERSON_COLOR,
      geometry,
    })),
    tailLamps: [],
    signalLamps: [],
  };
};

/**
 * A signal head with its base at the origin. All three lamps are lit because
 * the detector says a signal is there, not which color it is showing.
 */
const trafficLight = (): Draft => {
  const center = 0.55;
  const lampY = (index: number) => center + (1 - index) * 0.32;
  const housing = (geometry: BufferGeometry): Piece => ({
    part: "lit",
    color: TRIM_COLOR,
    geometry,
  });
  return {
    pieces: [
      housing(box([0.4, 1.06, 0.28], [0, center, 0])),
      housing(box([0.62, 1.3, 0.04], [0, center, -0.12])),
      housing(box([0.07, 0.5, 0.07], [0, center + 0.78, -0.02])),
      ...SIGNAL_LAMP_COLORS.map(
        (color, index): Piece => ({
          part: "glow",
          color,
          geometry: plain(
            new CylinderGeometry(0.115, 0.115, 0.05, 18),
            placed(vec(0, lampY(index), 0.16), [Math.PI / 2, 0, 0]),
          ),
        }),
      ),
    ],
    tailLamps: [],
    signalLamps: SIGNAL_LAMP_COLORS.map((color, index) => ({
      position: [0, lampY(index), 0.2],
      widthM: 0,
      color,
    })),
  };
};

/** Paints a piece one color per vertex, in the linear space three shades in. */
const tint = (geometry: BufferGeometry, hex: string) => {
  const color = new Color(hex);
  const count = geometry.getAttribute("position").count;
  const values = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    values[i * 3] = color.r;
    values[i * 3 + 1] = color.g;
    values[i * 3 + 2] = color.b;
  }
  geometry.setAttribute("color", new Float32BufferAttribute(values, 3));
};

/**
 * Merges a draft's pieces into one geometry per part, moved back so the end
 * nearest the viewer sits at the origin. The placement's depth is to the face
 * the detector measured, so a body centered there would draw half a length near.
 */
const finish = (
  draft: Draft,
  { w, h, l }: Dims,
  grounded: boolean,
  shiftZ: number,
): GlyphModel => {
  const grouped = new Map<GlyphPart, BufferGeometry[]>();
  for (const piece of draft.pieces) {
    if (piece.color !== undefined) {
      tint(piece.geometry, piece.color);
    }
    grouped.set(piece.part, [
      ...(grouped.get(piece.part) ?? []),
      piece.geometry,
    ]);
  }
  const parts: GlyphModel["parts"] = {};
  for (const [part, geometries] of grouped) {
    const merged = mergeGeometries(geometries);
    merged.translate(0, 0, shiftZ);
    parts[part] = merged;
    for (const geometry of geometries) {
      geometry.dispose();
    }
  }
  const shift = ([x, y, z]: GlyphPoint): GlyphPoint => [x, y, z + shiftZ];
  const shiftLamp = (lamp: LampSpot): LampSpot => ({
    ...lamp,
    position: shift(lamp.position),
  });
  return {
    parts,
    widthM: w,
    heightM: h,
    lengthM: l,
    grounded,
    tailLamps: draft.tailLamps.map(shiftLamp),
    signalLamps: draft.signalLamps.map(shiftLamp),
    lightbar: draft.lightbar && {
      red: shift(draft.lightbar.red),
      blue: shift(draft.lightbar.blue),
    },
  };
};

const build = (kind: PlacedKind): GlyphModel => {
  const [w, h, l] = GLYPH_SIZES[kind];
  const dims = { w, h, l };
  switch (kind) {
    case "police":
      return finish(car(dims, true), dims, true, -l / 2);
    case "car":
      return finish(car(dims, false), dims, true, -l / 2);
    case "truck":
      return finish(truck(dims), dims, true, -l / 2);
    case "bus":
      return finish(bus(dims), dims, true, -l / 2);
    case "motorcycle":
      return finish(motorcycle(dims), dims, true, -l / 2);
    case "bicycle":
      return finish(bicycle(dims), dims, true, -l / 2);
    case "person":
      return finish(person(), dims, true, 0);
    case "trafficLight":
      return finish(trafficLight(), dims, false, 0);
  }
};

const models = new Map<PlacedKind, GlyphModel>();

/**
 * The geometry for one kind of object, built on first use and shared by every
 * glyph of that kind, so the scene uploads each shape once however many are on
 * the road. Low-poly on purpose: a detailed model would claim a precision the
 * placement math lacks.
 */
export const glyphModel = (kind: PlacedKind): GlyphModel => {
  const existing = models.get(kind);
  if (existing) {
    return existing;
  }
  const built = build(kind);
  models.set(kind, built);
  return built;
};
