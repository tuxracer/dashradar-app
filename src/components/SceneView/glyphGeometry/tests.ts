import { Box3, Vector3 } from "three";
import type { BufferGeometry } from "three";
import { describe, expect, it } from "vitest";
import { HEIGHT_PRIORS } from "@/lib/scenePlacement";
import { glyphModel, GLYPH_SIZES } from "../glyphGeometry";

const KINDS = HEIGHT_PRIORS.map((prior) => prior.kind);

/** The box around every part of a model. */
const boundsOf = (kind: (typeof KINDS)[number]) => {
  const bounds = new Box3();
  for (const geometry of Object.values(glyphModel(kind).parts)) {
    geometry.computeBoundingBox();
    if (geometry.boundingBox) {
      bounds.union(geometry.boundingBox);
    }
  }
  return bounds;
};

/**
 * Share of a geometry's faces whose normal points away from a point inside it.
 * A face wound the wrong way is lit from the inside and culled from the
 * outside, so it draws as a hole.
 */
const outwardShare = (geometry: BufferGeometry, inside: Vector3) => {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  let outward = 0;
  const faces = position.count / 3;
  for (let face = 0; face < faces; face += 1) {
    const center = new Vector3();
    for (let corner = 0; corner < 3; corner += 1) {
      center.add(
        new Vector3().fromBufferAttribute(position, face * 3 + corner),
      );
    }
    center.divideScalar(3).sub(inside);
    if (new Vector3().fromBufferAttribute(normal, face * 3).dot(center) > 0) {
      outward += 1;
    }
  }
  return outward / faces;
};

describe("glyphModel", () => {
  it.each(KINDS)("builds a %s with something to draw", (kind) => {
    expect(boundsOf(kind).isEmpty()).toBe(false);
  });

  it.each(KINDS.filter((kind) => glyphModel(kind).grounded))(
    "stands a %s on the road, not in it or over it",
    (kind) => {
      const bounds = boundsOf(kind);
      expect(bounds.min.y).toBeGreaterThanOrEqual(-0.001);
      expect(bounds.min.y).toBeLessThan(0.12);
    },
  );

  it.each(["police", "car", "truck", "bus", "motorcycle", "bicycle"] as const)(
    "puts the near end of a %s at the origin, with its body behind it",
    (kind) => {
      const bounds = boundsOf(kind);
      expect(bounds.max.z).toBeCloseTo(0, 1);
      expect(bounds.min.z).toBeCloseTo(-GLYPH_SIZES[kind][2], 1);
    },
  );

  it("keeps the lightbar over the patrol car it belongs to", () => {
    const model = glyphModel("police");
    const bounds = boundsOf("police");
    for (const point of [model.lightbar?.red, model.lightbar?.blue]) {
      expect(point?.[2]).toBeGreaterThan(bounds.min.z);
      expect(point?.[2]).toBeLessThan(bounds.max.z);
    }
    expect(model.lightbar?.red[0]).toBeLessThan(0);
    expect(model.lightbar?.blue[0]).toBeGreaterThan(0);
  });

  it("winds a car's body so every face points outward", () => {
    const model = glyphModel("car");
    const [, height, length] = GLYPH_SIZES.car;
    const paint = model.parts.paint;
    expect(paint).toBeDefined();
    if (paint) {
      expect(
        outwardShare(paint, new Vector3(0, height * 0.45, -length / 2)),
      ).toBe(1);
    }
  });

  it("hands back the same geometry every time, so it uploads once", () => {
    expect(glyphModel("bus")).toBe(glyphModel("bus"));
  });
});
