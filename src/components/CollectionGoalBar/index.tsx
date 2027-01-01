type CollectionGoalBarProps = {
  /** Frames collected so far. May pass the goal. */
  count: number;
  /** Frames being collected. Above zero. */
  goal: number;
};

/**
 * Developer option: progress toward a collection goal, along the bottom of
 * the glass over whatever view is on. The count is the large figure because
 * it is what a glance is for. It only changes when a frame lands, so it
 * costs nothing idle.
 */
export const CollectionGoalBar = ({ count, goal }: CollectionGoalBarProps) => {
  const reached = count >= goal;
  const percent = Math.min(count / goal, 1) * 100;
  return (
    <div
      data-testid="collection-goal-bar"
      data-reached={reached}
      className="pointer-events-none absolute inset-x-6 bottom-[max(1rem,env(safe-area-inset-bottom))] flex items-end gap-6"
    >
      <span className="flex items-baseline gap-2 leading-[0.8]">
        <span className="text-[4rem] font-bold tabular-nums text-hud-amber">
          {count}
        </span>
        <span className="text-2xl font-semibold tabular-nums tracking-[0.08em] text-white/65">
          / {goal}
        </span>
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-2 pb-0.5">
        <span className="self-end text-base font-semibold tabular-nums tracking-[0.16em] text-white/65">
          {reached ? "GOAL REACHED" : `${goal - count} TO GO`}
        </span>
        <span className="relative h-2.5 overflow-hidden rounded-full bg-white/15">
          <span
            data-testid="collection-goal-fill"
            style={{ width: `${percent}%` }}
            className="absolute inset-y-0 left-0 rounded-full bg-hud-amber transition-[width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
          />
        </span>
      </span>
    </div>
  );
};
