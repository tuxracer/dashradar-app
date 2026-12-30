import { useEffect, useState } from "react";
import { useThree } from "@react-three/fiber";
import { AdditiveBlending } from "three";
import type { CanvasTexture } from "three";
import { corridorHalfWidthM, DRAW_RANGE_M } from "@/lib/scenePlacement";
import {
  CORRIDOR_LINE,
  GROUND_COLOR,
  GROUND_OPACITY,
  GROUND_SIZE_M,
  HEADLIGHT_POOL,
  HEADLIGHTS,
  HORIZON_GLOW,
  RANGE_ARC,
  RANGE_ARC_HALF_SPREAD_RAD,
  RANGE_ARCS_M,
  RANGE_LABEL,
  RANGE_LABEL_BEARING_RAD,
  RANGE_LABEL_FONT,
  RANGE_LABEL_MAX_M,
  RENDER_ORDER,
  RIM_LIGHT,
  SKY_LIGHT,
  UNIT_PLANE,
} from "../consts";
import { horizonTexture, poolTexture, textTexture } from "../sceneTextures";

/** Lays a quad flat on the road. */
const FLAT: [number, number, number] = [-Math.PI / 2, 0, 0];

/**
 * The corridor's left and right edges as straight strips from the camera out
 * to the drawing range, built from the filter's own width so the line on the
 * road is the line the filter cuts at.
 */
const CORRIDOR_EDGES = ([-1, 1] as const).map((side) => {
  const near = corridorHalfWidthM(0);
  const far = corridorHalfWidthM(DRAW_RANGE_M);
  return {
    side,
    midX: (near + far) / 2,
    angle: Math.atan2(far - near, DRAW_RANGE_M),
    length: Math.hypot(far - near, DRAW_RANGE_M),
  };
});

/** A distance and the texture that spells it. */
type RangeLabel = { rangeM: number; texture: CanvasTexture };

/**
 * The range labels' textures, drawn once the HUD font is ready; a canvas asked
 * for a face that has not loaded draws in another one and never corrects it.
 */
const useRangeLabels = (): RangeLabel[] => {
  const invalidate = useThree((state) => state.invalidate);
  const [labels, setLabels] = useState<RangeLabel[]>([]);

  useEffect(() => {
    let cancelled = false;
    let minted: RangeLabel[] = [];
    const draw = () => {
      if (cancelled) {
        return;
      }
      minted = RANGE_ARCS_M.filter(
        (rangeM) => rangeM <= RANGE_LABEL_MAX_M,
      ).flatMap((rangeM) => {
        const texture = textTexture(String(rangeM), RANGE_LABEL.color);
        return texture ? [{ rangeM, texture }] : [];
      });
      setLabels(minted);
      invalidate();
    };
    void document.fonts.load(RANGE_LABEL_FONT).then(draw, draw);
    return () => {
      cancelled = true;
      for (const label of minted) {
        label.texture.dispose();
      }
    };
  }, [invalidate]);

  return labels;
};

/**
 * Everything in the scene that is not a detection: the light, the wet road, the
 * glow on the horizon, and the range arcs. All of it is static, so it costs
 * nothing between the frames the glyphs ask for.
 *
 * The arcs replace a ground grid because distance is the one thing about the
 * road this app actually knows. Lane lines would be a guess. The two amber
 * lines are not the road either: they are the corridor the scene draws traffic
 * inside, shown so that what is left out can be checked against it.
 */
export const SceneGround = () => {
  const labels = useRangeLabels();
  const pool = poolTexture();
  const horizon = horizonTexture();

  return (
    <>
      <hemisphereLight
        args={[SKY_LIGHT.sky, SKY_LIGHT.ground, SKY_LIGHT.intensity]}
      />
      <directionalLight
        color={RIM_LIGHT.color}
        intensity={RIM_LIGHT.intensity}
        position={[...RIM_LIGHT.position]}
      />
      <pointLight
        color={HEADLIGHTS.color}
        intensity={HEADLIGHTS.intensity}
        distance={HEADLIGHTS.distance}
        decay={HEADLIGHTS.decay}
        position={[...HEADLIGHTS.position]}
      />
      {horizon && (
        <mesh
          geometry={UNIT_PLANE}
          position={[0, HORIZON_GLOW.size[1] / 2, HORIZON_GLOW.z]}
          scale={[HORIZON_GLOW.size[0], HORIZON_GLOW.size[1], 1]}
          renderOrder={RENDER_ORDER.horizon}
        >
          <meshBasicMaterial
            map={horizon}
            color={HORIZON_GLOW.color}
            opacity={HORIZON_GLOW.opacity}
            transparent
            depthWrite={false}
            fog={false}
          />
        </mesh>
      )}
      <mesh
        geometry={UNIT_PLANE}
        rotation={FLAT}
        scale={[GROUND_SIZE_M, GROUND_SIZE_M, 1]}
        renderOrder={RENDER_ORDER.road}
      >
        <meshBasicMaterial
          color={GROUND_COLOR}
          opacity={GROUND_OPACITY}
          transparent
          depthWrite={false}
        />
      </mesh>
      {pool && (
        <mesh
          geometry={UNIT_PLANE}
          rotation={FLAT}
          position={[0, 0.011, HEADLIGHT_POOL.centerZ]}
          scale={[HEADLIGHT_POOL.size[0], HEADLIGHT_POOL.size[1], 1]}
          renderOrder={RENDER_ORDER.onRoad}
        >
          <meshBasicMaterial
            map={pool}
            color={HEADLIGHT_POOL.color}
            opacity={HEADLIGHT_POOL.opacity}
            transparent
            depthWrite={false}
            blending={AdditiveBlending}
          />
        </mesh>
      )}
      {RANGE_ARCS_M.map((rangeM) => {
        const half = RANGE_ARC.halfWidthM + rangeM * RANGE_ARC.halfWidthPerM;
        return (
          <mesh
            key={rangeM}
            rotation={FLAT}
            position={[0, 0.012, 0]}
            renderOrder={RENDER_ORDER.onRoad}
          >
            <ringGeometry
              args={[
                rangeM - half,
                rangeM + half,
                96,
                1,
                Math.PI / 2 - RANGE_ARC_HALF_SPREAD_RAD,
                RANGE_ARC_HALF_SPREAD_RAD * 2,
              ]}
            />
            <meshBasicMaterial
              color={RANGE_ARC.color}
              opacity={RANGE_ARC.opacity}
              transparent
              depthWrite={false}
            />
          </mesh>
        );
      })}
      {CORRIDOR_EDGES.map((edge) => (
        <group
          key={edge.side}
          position={[edge.side * edge.midX, 0.012, -DRAW_RANGE_M / 2]}
          rotation={[0, -edge.side * edge.angle, 0]}
        >
          <mesh
            geometry={UNIT_PLANE}
            rotation={FLAT}
            scale={[CORRIDOR_LINE.widthM, edge.length, 1]}
            renderOrder={RENDER_ORDER.onRoad}
          >
            <meshBasicMaterial
              color={CORRIDOR_LINE.color}
              opacity={CORRIDOR_LINE.opacity}
              transparent
              depthWrite={false}
            />
          </mesh>
        </group>
      ))}
      {labels.map(({ rangeM, texture }) => {
        const height = RANGE_LABEL.heightM + rangeM * RANGE_LABEL.heightPerM;
        const { width, height: rows } = texture.image as HTMLCanvasElement;
        return (
          <sprite
            key={rangeM}
            position={[
              -Math.sin(RANGE_LABEL_BEARING_RAD) * rangeM,
              height * 0.62,
              -Math.cos(RANGE_LABEL_BEARING_RAD) * rangeM,
            ]}
            scale={[(height * width) / rows, height, 1]}
            renderOrder={RENDER_ORDER.glow}
          >
            <spriteMaterial
              map={texture}
              opacity={RANGE_LABEL.opacity}
              transparent
              depthWrite={false}
              fog={false}
            />
          </sprite>
        );
      })}
    </>
  );
};
