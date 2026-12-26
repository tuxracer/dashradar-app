import type { Size } from "@/lib/detection";

type ResolutionIndicatorProps = {
  /** The feed's granted size, undefined until a stream is up. */
  size?: Size;
};

/**
 * Amber pill showing the size of the frames the camera is actually handing
 * over, which is what the scan is cut from. The granted size, not the one
 * asked for: a browser may crop or scale the request, and that difference is
 * the thing this is here to show.
 */
export const ResolutionIndicator = ({ size }: ResolutionIndicatorProps) => {
  const label = size ? `${size.width} × ${size.height}` : "-- × --";
  return (
    <span
      data-testid="resolution-indicator"
      className="pointer-events-none whitespace-nowrap rounded-full border border-hud-amber/45 px-3 py-0.5 text-[13px] font-semibold tabular-nums tracking-[0.22em] text-hud-amber"
    >
      {label}
    </span>
  );
};
