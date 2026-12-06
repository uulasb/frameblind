import { eventCoverage, hasDuration, type EventInterval } from './coverage';
import { MAX_BUDGET, MIN_BUDGET } from './sampling';

/** Timestamps a strategy's algorithm puts inside the event at one frame budget. */
export interface BudgetCell {
  budget: number;
  timestampsInside: number;
}

/**
 * Temporal sampling coverage of one event at every frame budget, from the sampling algorithm
 * alone: `sample(budget)` must return the algorithm's timestamps for that budget, so samples
 * moved by hand in the workspace play no part. Uses the same half-open `[start, end)` test as
 * every other coverage figure. Null for an event with no duration.
 */
export function coverageAcrossBudgets(
  sample: (budget: number) => readonly number[],
  event: EventInterval,
  min = MIN_BUDGET,
  max = MAX_BUDGET,
): BudgetCell[] | null {
  if (!hasDuration(event)) return null;
  const cells: BudgetCell[] = [];
  for (let budget = min; budget <= max; budget++) {
    cells.push({ budget, timestampsInside: eventCoverage(sample(budget), event)!.insideCount });
  }
  return cells;
}

/** Consecutive budgets with a timestamp inside, as inclusive `[from, to]` runs. */
export function coveredRuns(cells: readonly BudgetCell[]): [number, number][] {
  const runs: [number, number][] = [];
  for (const c of cells) {
    if (c.timestampsInside === 0) continue;
    const last = runs[runs.length - 1];
    if (last && last[1] === c.budget - 1) last[1] = c.budget;
    else runs.push([c.budget, c.budget]);
  }
  return runs;
}

/**
 * True when some budget covers the event and a larger one does not: adding frames moved every
 * timestamp off it. Says nothing about how a model would perform.
 */
export function losesCoverage(cells: readonly BudgetCell[]): boolean {
  let seen = false;
  for (const c of cells) {
    if (c.timestampsInside > 0) seen = true;
    else if (seen) return true;
  }
  return false;
}

/** One plain sentence about the sweep, e.g. "Inside at 2, 6, 10 and 14–15 frames." */
export function describeSweep(cells: readonly BudgetCell[]): string {
  if (cells.length === 0) return '';
  const min = cells[0]!.budget;
  const max = cells[cells.length - 1]!.budget;
  const runs = coveredRuns(cells);
  if (runs.length === 0) return `No budget from ${min} to ${max} puts a timestamp inside.`;
  if (runs.length === 1 && runs[0]![0] === min && runs[0]![1] === max) {
    return `Every budget from ${min} to ${max} puts a timestamp inside.`;
  }
  if (runs.length === 1 && runs[0]![1] === max) return `Inside from ${runs[0]![0]} frames up.`;
  const parts = runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`));
  if (parts.length === 1) return `Inside at ${parts[0]} frames only.`;
  const list =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `Inside at ${list} frames; not at the budgets between.`;
}
