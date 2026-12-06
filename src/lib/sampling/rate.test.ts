import { describe, expect, it } from 'vitest';
import { planRate, rateGridCount, rateStrategy } from './rate';

const spread = { fps: 1, overCap: 'spread' as const };

describe('fixed-rate sampling', () => {
  it('samples i / fps from 0, keeping only times before the end', () => {
    expect(rateStrategy.sample({ duration: 4, budget: 32 }, spread)).toEqual([0, 1, 2, 3]);
    expect(rateStrategy.sample({ duration: 4.2, budget: 32 }, spread)).toEqual([0, 1, 2, 3, 4]);
    expect(rateStrategy.sample({ duration: 1, budget: 32 }, { ...spread, fps: 3 })).toEqual([
      0, 0.333333, 0.666667,
    ]);
  });

  it('does not add a point at the end when duration * fps is an integer up to float error', () => {
    expect(rateGridCount(0.3, 10)).toBe(3);
    expect(rateGridCount(12, 2)).toBe(24);
    expect(rateGridCount(0.001, 1)).toBe(1);
  });

  it('uses fewer frames than the budget when the rate asks for fewer', () => {
    const plan = planRate({ duration: 5, budget: 16 }, spread);
    expect(plan).toMatchObject({ gridCount: 5, used: 5, capped: false });
  });

  it('spread keeps budget points of the grid, from the first to the last', () => {
    const plan = planRate({ duration: 10, budget: 4 }, { fps: 2, overCap: 'spread' });
    expect(plan.gridCount).toBe(20);
    expect(plan.capped).toBe(true);
    expect(plan.gridIndices).toEqual([0, 6, 13, 19]);
    expect(rateStrategy.sample({ duration: 10, budget: 4 }, { fps: 2, overCap: 'spread' })).toEqual(
      [0, 3, 6.5, 9.5],
    );
  });

  it('spread timestamps stay on the rate grid and never repeat', () => {
    for (const fps of [0.5, 1, 2.5, 25, 60]) {
      for (const budget of [2, 7, 16, 32]) {
        const t = rateStrategy.sample({ duration: 37.3, budget }, { fps, overCap: 'spread' });
        expect(new Set(t).size).toBe(t.length);
        expect(t.length).toBe(Math.min(budget, rateGridCount(37.3, fps)));
        for (const x of t) expect(Math.abs(x * fps - Math.round(x * fps))).toBeLessThan(1e-4);
      }
    }
  });

  it('first keeps the first budget points and leaves the rest of the clip unsampled', () => {
    expect(rateStrategy.sample({ duration: 10, budget: 4 }, { fps: 2, overCap: 'first' })).toEqual([
      0, 0.5, 1, 1.5,
    ]);
  });

  it('a budget of one is the first frame', () => {
    expect(rateStrategy.sample({ duration: 10, budget: 1 }, spread)).toEqual([0]);
  });

  it('returns nothing for an invalid rate or clip', () => {
    expect(rateStrategy.sample({ duration: 10, budget: 8 }, { ...spread, fps: 0 })).toEqual([]);
    expect(rateStrategy.sample({ duration: 10, budget: 8 }, { ...spread, fps: NaN })).toEqual([]);
    expect(rateStrategy.sample({ duration: 10, budget: 8 }, { ...spread, fps: 1000 })).toEqual([]);
    expect(rateStrategy.sample({ duration: 0, budget: 8 }, spread)).toEqual([]);
  });
});
