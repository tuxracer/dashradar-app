import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { useThree } from "@react-three/fiber";
import { AdditiveBlending } from "three";
import type { CanvasTexture } from "three";
import type { PlacedKind } from "@/lib/scenePlacement";
import {
  ID_TAG,
  LIGHTBAR_GLOW,
  RANGE_LABEL_FONT,
  RENDER_ORDER,
  SIGNAL_HALO,
  TAIL_HALO,
  TAIL_STREAK,
  UNIT_PLANE,
} from "../consts";
import {
  CAR_PAINT_COLOR,
  glyphModel,
  LIGHTBAR_BLUE,
  LIGHTBAR_BLUE_DIM,
  LIGHTBAR_RED,
  LIGHTBAR_RED_DIM,
} from "../glyphGeometry";
import type { GlyphModel, GlyphPoint, LampSpot } from "../glyphGeometry";
import { usePoliceStrobe } from "../policeStrobe";
import {
  haloTexture,
  poolTexture,
  streakTexture,
  textTexture,
} from "../sceneTextures";

/** Lays a quad flat on the road. */
const FLAT: [number, number, number] = [-Math.PI / 2, 0, 0];

/** Turns a glyph upside down through the road, which is its reflection. */
const MIRRORED: [number, number, number] = [1, -1, 1];

/**
 * Every glyph material carries its authored opacity here and is marked
 * transparent, because the scene's fade multiplies against it; a material
 * without one drops out of the fades.
 */
const fades = (baseOpacity = 1) => ({
  transparent: true,
  userData: { baseOpacity },
});

/** A halo in the air over a lamp, always facing the viewer. */
const Halo = ({
  color,
  opacity,
  position,
  size,
  visible = true,
}: {
  color: string;
  opacity: number;
  position: GlyphPoint;
  size: readonly [number, number];
  visible?: boolean;
}) => {
  const map = haloTexture();
  if (!map) {
    return null;
  }
  return (
    <sprite
      position={[...position]}
      scale={[size[0], size[1], 1]}
      renderOrder={RENDER_ORDER.glow}
      visible={visible}
    >
      <spriteMaterial
        map={map}
        color={color}
        depthWrite={false}
        blending={AdditiveBlending}
        opacity={opacity}
        {...fades(opacity)}
      />
    </sprite>
  );
};

/**
 * The glow of one tail lamp: a halo over it and its smear down the wet road.
 * The smear's group is flagged so the scene can turn it toward the viewer,
 * which is the way a reflection on a road runs.
 */
const TailGlow = ({ lamp }: { lamp: LampSpot }) => {
  const streak = streakTexture();
  const [x, y, z] = lamp.position;
  return (
    <>
      <Halo
        color={lamp.color}
        opacity={TAIL_HALO.opacity}
        position={[x, y, z + 0.08]}
        size={[lamp.widthM * 1.4 + 0.8, TAIL_HALO.heightM]}
      />
      {streak && (
        <group position={[x, 0.013, z]} userData={{ facesViewer: true }}>
          <mesh
            geometry={UNIT_PLANE}
            rotation={FLAT}
            position={[0, 0, TAIL_STREAK.lengthM / 2 + 0.1]}
            scale={[lamp.widthM + 0.6, TAIL_STREAK.lengthM, 1]}
            renderOrder={RENDER_ORDER.onRoad}
          >
            <meshBasicMaterial
              map={streak}
              color={lamp.color}
              depthWrite={false}
              blending={AdditiveBlending}
              opacity={
                lamp.widthM > 0
                  ? TAIL_STREAK.opacity
                  : TAIL_STREAK.singleOpacity
              }
              {...fades(
                lamp.widthM > 0
                  ? TAIL_STREAK.opacity
                  : TAIL_STREAK.singleOpacity,
              )}
            />
          </mesh>
        </group>
      )}
    </>
  );
};

/** The two halves of a lightbar: which strobe phase lights each, and its colors. */
const LIGHTBAR_HALVES = [
  { phase: "red", part: "lampRed", lit: LIGHTBAR_RED, dim: LIGHTBAR_RED_DIM },
  {
    phase: "blue",
    part: "lampBlue",
    lit: LIGHTBAR_BLUE,
    dim: LIGHTBAR_BLUE_DIM,
  },
] as const;

/**
 * The roof lightbar: two lamps taking turns, a halo over whichever is lit, and
 * a pool of that color on the road. No light is cast; what sells it is all
 * three changing together.
 *
 * The one exception to this view's self-parking frame loop, bounded twice: only
 * while a patrol car is on screen, and once per flip rather than per frame.
 * Under reduced motion both halves stay lit and nothing flips.
 */
const Lightbar = ({ model }: { model: GlyphModel }) => {
  const phase = usePoliceStrobe();
  const invalidate = useThree((state) => state.invalidate);
  const pool = poolTexture();

  useEffect(() => {
    invalidate();
  }, [phase, invalidate]);

  const { lightbar } = model;
  if (!lightbar) {
    return null;
  }
  const steady = phase === undefined;
  const haloSize = LIGHTBAR_GLOW.haloSizeM * (steady ? 0.5 : 1);

  return (
    <>
      {LIGHTBAR_HALVES.map((half) => {
        const on = steady || phase === half.phase;
        const [x, y, z] = lightbar[half.phase];
        const lamp = (
          <mesh geometry={model.parts[half.part]}>
            <meshBasicMaterial color={on ? half.lit : half.dim} {...fades()} />
          </mesh>
        );
        return (
          <group key={half.phase}>
            {lamp}
            <group scale={MIRRORED}>{lamp}</group>
            <Halo
              color={half.lit}
              opacity={LIGHTBAR_GLOW.haloOpacity}
              position={[x, y + 0.05, z + 0.1]}
              size={[haloSize, haloSize]}
              visible={on}
            />
            {pool && (
              <mesh
                geometry={UNIT_PLANE}
                rotation={FLAT}
                position={[Math.sign(x) * 0.5, 0.016, z]}
                scale={[
                  model.widthM * LIGHTBAR_GLOW.poolScale[0],
                  model.lengthM * LIGHTBAR_GLOW.poolScale[1],
                  1,
                ]}
                renderOrder={RENDER_ORDER.onRoad}
                visible={phase === half.phase}
              >
                <meshBasicMaterial
                  map={pool}
                  color={half.lit}
                  depthWrite={false}
                  blending={AdditiveBlending}
                  opacity={LIGHTBAR_GLOW.poolOpacity}
                  {...fades(LIGHTBAR_GLOW.poolOpacity)}
                />
              </mesh>
            )}
          </group>
        );
      })}
    </>
  );
};

/** The solid meshes of a glyph: its paint, everything else lit, and its lamps. */
const Body = ({ model, paint }: { model: GlyphModel; paint: string }) => (
  <>
    {model.parts.paint && (
      <mesh geometry={model.parts.paint}>
        <meshLambertMaterial color={paint} {...fades()} />
      </mesh>
    )}
    {model.parts.lit && (
      <mesh geometry={model.parts.lit}>
        <meshLambertMaterial vertexColors {...fades()} />
      </mesh>
    )}
    {model.parts.glow && (
      <mesh geometry={model.parts.glow}>
        <meshBasicMaterial vertexColors {...fades()} />
      </mesh>
    )}
  </>
);

/**
 * A track's short id, floating over its glyph so two alike objects can be told
 * apart and followed from scan to scan. Anchored by its bottom edge and never
 * mirrored, fogged, or shrunk with distance: it is a caption, not part of the
 * scene.
 */
const IdTag = ({ text, heightM }: { text: string; heightM: number }) => {
  const invalidate = useThree((state) => state.invalidate);
  const [texture, setTexture] = useState<CanvasTexture>();

  useEffect(() => {
    let cancelled = false;
    let minted: CanvasTexture | undefined;
    // After the HUD font is ready, since a canvas drawn before it stays in the
    // fallback face.
    const draw = () => {
      if (cancelled) {
        return;
      }
      minted = textTexture(text, ID_TAG.color);
      setTexture(minted);
      invalidate();
    };
    void document.fonts.load(RANGE_LABEL_FONT).then(draw, draw);
    return () => {
      cancelled = true;
      minted?.dispose();
    };
  }, [text, invalidate]);

  if (!texture) {
    return null;
  }
  const { width, height } = texture.image as HTMLCanvasElement;
  return (
    <sprite
      position={[0, heightM, 0]}
      center={[0.5, 0]}
      scale={[(ID_TAG.height * width) / height, ID_TAG.height, 1]}
      renderOrder={RENDER_ORDER.glow}
    >
      <spriteMaterial
        map={texture}
        sizeAttenuation={false}
        depthWrite={false}
        fog={false}
        opacity={ID_TAG.opacity}
        {...fades(ID_TAG.opacity)}
      />
    </sprite>
  );
};

/**
 * The glyph for one placed kind, based at the group origin so the animator only
 * ever positions the group. Anything standing on the road is drawn a second
 * time upside down beneath it; the road is laid over that copy, and what shows
 * through is the reflection.
 */
export const SceneGlyph = ({
  kind,
  color,
  elevationM,
  tag,
}: {
  kind: PlacedKind;
  /** The object's minted identity color, worn by a plain car's paint. */
  color?: string;
  elevationM: number;
  /** The short id written over the glyph. */
  tag: string;
}): ReactElement => {
  const model = glyphModel(kind);
  const paint = color ?? CAR_PAINT_COLOR;

  return (
    <group position={[0, elevationM, 0]}>
      <Body model={model} paint={paint} />
      {model.grounded && (
        <group scale={MIRRORED}>
          <Body model={model} paint={paint} />
        </group>
      )}
      {model.tailLamps.map((lamp) => (
        <TailGlow key={lamp.position.join()} lamp={lamp} />
      ))}
      {model.signalLamps.map((lamp) => (
        <Halo
          key={lamp.position.join()}
          color={lamp.color}
          opacity={SIGNAL_HALO.opacity}
          position={lamp.position}
          size={[SIGNAL_HALO.sizeM, SIGNAL_HALO.sizeM]}
        />
      ))}
      {model.lightbar && <Lightbar model={model} />}
      <IdTag text={tag} heightM={model.heightM} />
    </group>
  );
};
