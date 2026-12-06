import { describe, expect, it } from 'vitest';
import {
  coverageAcrossBudgets,
  coveredRuns,
  describeSweep,
  losesCoverage,
  type BudgetCell,
} from './budgetCoverage';
import { randomStrategy, uniformStrategy } from './sampling';

const midpoints = (duration: number) => (budget: number) =>
  uniformStrategy.sample({ duration, budget }, { endpoints: 'midpoint' });
const seeded = (duration: number, seed: string) => (budget: number) =>
  randomStrategy.sample({ duration, budget }, { seed });
const cells = (covered: number[], min = 2, max = 32): BudgetCell[] =>
  Array.from({ length: max - min + 1 }, (_, i) => ({
    budget: min + i,
    timestampsInside: covered.includes(min + i) ? 1 : 0,
  }));

describe('coverageAcrossBudgets', () => {
  it('uses the real samplers and half-open coverage at every budget from 2 to 32', () => {
    const sweep = coverageAcrossBudgets(midpoints(24), { start: 5.942, end: 6.442 })!;
    expect(sweep.map((c) => c.budget)).toEqual(Array.from({ length: 31 }, (_, i) => i + 2));
    // Uniform midpoints over 24 s: 6.000 s is a midpoint at 2 frames; at 3-5 none falls inside.
    expect(sweep.slice(0, 5).map((c) => c.timestampsInside)).toEqual([1, 0, 0, 0, 1]);
  });

  it('is deterministic: the same inputs give the same sweep', () => {
    const event = { start: 7.3, end: 7.7 };
    expect(coverageAcrossBudgets(seeded(12, '42'), event)).toEqual(
      coverageAcrossBudgets(seeded(12, '42'), event),
    );
  });

  it('treats the event end as excluded, like every other coverage figure', () => {
    // At 2 midpoints over 12 s the timestamps are 3 and 9.
    expect(coverageAcrossBudgets(midpoints(12), { start: 2, end: 3 }, 2, 2)).toEqual([
      { budget: 2, timestampsInside: 0 },
    ]);
    expect(coverageAcrossBudgets(midpoints(12), { start: 3, end: 4 }, 2, 2)).toEqual([
      { budget: 2, timestampsInside: 1 },
    ]);
  });

  it('states nothing for an event with no duration', () => {
    expect(coverageAcrossBudgets(midpoints(12), { start: 5, end: 5 })).toBeNull();
  });

  it('shows seeded random keeps coverage once it has it: more draws extend the same sequence', () => {
    const sweep = coverageAcrossBudgets(seeded(12, '42'), { start: 7.3, end: 7.7 })!;
    expect(losesCoverage(sweep)).toBe(false);
    expect(describeSweep(sweep)).toBe('Inside from 8 frames up.');
  });

  it('shows uniform midpoints can lose an event a smaller budget covered', () => {
    const sweep = coverageAcrossBudgets(midpoints(12), { start: 7.3, end: 7.7 })!;
    expect(losesCoverage(sweep)).toBe(true);
    // The bundled sample: 8 midpoints miss the flash, as the demonstration says.
    expect(sweep.find((c) => c.budget === 8)!.timestampsInside).toBe(0);
  });
});

describe('describing a sweep', () => {
  it('groups consecutive budgets into runs', () => {
    expect(coveredRuns(cells([2, 6, 10, 14, 15]))).toEqual([
      [2, 2],
      [6, 6],
      [10, 10],
      [14, 15],
    ]);
    expect(describeSweep(cells([2, 6, 10, 14, 15]))).toBe(
      'Inside at 2, 6, 10 and 14–15 frames; not at the budgets between.',
    );
  });

  it('names the plain cases plainly', () => {
    expect(describeSweep(cells([]))).toBe('No budget from 2 to 32 puts a timestamp inside.');
    expect(describeSweep(cells(Array.from({ length: 31 }, (_, i) => i + 2)))).toBe(
      'Every budget from 2 to 32 puts a timestamp inside.',
    );
    expect(describeSweep(cells([5]))).toBe('Inside at 5 frames only.');
    expect(describeSweep(cells([5, 6, 7]))).toBe('Inside at 5–7 frames only.');
  });
});
