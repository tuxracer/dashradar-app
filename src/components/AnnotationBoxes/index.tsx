import { useEffect, useState } from "react";
import type { ProjectAnnotation } from "@/lib/roboflowUpload";

type ReadAnnotation = (
  id: string,
) => Promise<{ annotation?: ProjectAnnotation } | undefined>;

/**
 * The boxes annotated on one project image: undefined until Roboflow has
 * answered, null if it had none to give. One request per image looked at,
 * since the listing carries only counts.
 */
export const useProjectAnnotation = (
  id: string | undefined,
  read: ReadAnnotation | undefined,
): ProjectAnnotation | null | undefined => {
  const [held, setHeld] = useState<{
    id: string;
    of: ProjectAnnotation | null;
  }>();
  useEffect(() => {
    if (id === undefined || !read) {
      return;
    }
    let cancelled = false;
    void read(id).then((details) => {
      if (!cancelled) {
        setHeld({ id, of: details?.annotation ?? null });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [id, read]);
  // Never the last image's boxes over the next image's picture.
  return held !== undefined && held.id === id ? held.of : undefined;
};

type AnnotationBoxesProps = {
  annotation?: ProjectAnnotation;
};

/**
 * An image's annotated boxes, drawn over a picture that fills the same parent
 * with `object-contain`. An SVG in the picture's own pixels, because its
 * default fit letterboxes exactly the way `object-contain` does, so the boxes
 * land on the picture without measuring it.
 */
export const AnnotationBoxes = ({ annotation }: AnnotationBoxesProps) =>
  annotation && annotation.boxes.length > 0 ? (
    <svg
      data-testid="annotation-boxes"
      viewBox={`0 0 ${annotation.width} ${annotation.height}`}
      className="pointer-events-none absolute inset-0 h-full w-full"
    >
      {annotation.boxes.map((box, index) => (
        <rect
          // Boxes have no identity beyond their place in the list.
          key={index}
          x={box.xmin}
          y={box.ymin}
          width={box.xmax - box.xmin}
          height={box.ymax - box.ymin}
          fill="none"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
          className="stroke-hud-amber"
        />
      ))}
    </svg>
  ) : null;
