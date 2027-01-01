type CollectionGoalIndicatorProps = {
  /** Frames collected so far. May pass the goal. */
  count: number;
  /** Frames being collected. Above zero. */
  goal: number;
};

/**
 * Developer option: the status-bar pill for a collection goal, which is its
 * own progress bar. The fill behind the numbers is the share of the goal
 * collected. It only changes when a frame lands, so it costs nothing idle.
 */
export const CollectionGoalIndicator = ({
  count,
  goal,
}: CollectionGoalIndicatorProps) => {
  const reached = count >= goal;
  const percent = Math.min(count / goal, 1) * 100;
  return (
    <span
      data-testid="collection-goal-indicator"
      data-reached={reached}
      className="pointer-events-none relative min-w-44 overflow-hidden whitespace-nowrap rounded-full border border-hud-amber/45 px-3 py-0.5 text-center text-[13px] font-semibold tabular-nums tracking-[0.22em] text-hud-amber"
    >
      <span
        data-testid="collection-goal-fill"
        style={{ width: `${percent}%` }}
        className="absolute inset-y-0 left-0 bg-hud-amber/30 transition-[width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
      />
      <span className="relative">
        {count} / {goal} · {reached ? "DONE" : `${goal - count} TO GO`}
      </span>
    </span>
  );
};
