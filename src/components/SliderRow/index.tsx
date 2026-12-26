import { RotateCcw } from "lucide-react";

type SliderRowProps = {
  /** The setting's name, as it reads on the glass. */
  label: string;
  /** One short sentence saying what changes. */
  description: string;
  value: number;
  /** The value the setting starts at, which Reset returns it to. */
  defaultValue: number;
  min: number;
  max: number;
  step: number;
  /** How the value reads beside the label. */
  format: (value: number) => string;
  onChange: (value: number) => void;
};

/**
 * One setting picked on a slider, with a button that puts it back where it
 * started. A slider is the one control a stray touch can move without anyone
 * noticing, and nothing else on the row says what the value used to be. The
 * button keeps its place while there is nothing to reset, so moving the
 * slider never shifts the slider.
 */
export const SliderRow = ({
  label,
  description,
  value,
  defaultValue,
  min,
  max,
  step,
  format,
  onChange,
}: SliderRowProps) => (
  <div className="flex min-h-16 items-center gap-4 py-4">
    <span className="flex min-w-0 flex-1 flex-col gap-2">
      <span className="flex items-center justify-between gap-6">
        <span className="text-lg font-semibold tracking-[0.06em] text-white/90">
          {label}
        </span>
        <span className="text-base font-semibold tabular-nums tracking-[0.12em] text-white/60">
          {format(value)}
        </span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        aria-label={label}
        className="h-3 w-full cursor-pointer appearance-none rounded-full bg-white/20 accent-hud-amber"
      />
      <span className="text-sm font-medium text-white/45">{description}</span>
    </span>
    <button
      type="button"
      aria-label={`Reset ${label}`}
      disabled={value === defaultValue}
      onClick={() => onChange(defaultValue)}
      className="flex min-h-14 shrink-0 items-center gap-2 rounded-xl border border-white/25 px-4 text-base font-semibold tracking-[0.12em] text-white/90 transition active:scale-[0.97] disabled:opacity-30 motion-reduce:transition-none"
    >
      <RotateCcw className="h-5 w-5 shrink-0" strokeWidth={2} />
      RESET
    </button>
  </div>
);
