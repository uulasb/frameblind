import { describe, expect, it } from 'vitest';
import { curveColumns, summarizeChange } from './summary';
import type { ChangeRow } from './track';

const rows: ChangeRow[] = Array.from({ length: 40 }, (_, i) => ({
  from: i * 0.1,
  to: (i + 1) * 0.1,
  score: i === 10 || i === 30 ? 0.5 : 0.005,
}));
const at = (...times: number[]) =>
  times.map((time, index) => ({
    index,
    time,
    baseIndex: index,
    manual: false,
    algorithmTime: time,
  }));

describe('summarizeChange', () => {
  it('names the lanes with a timestamp inside each interval', () => {
    const s = summarizeChange(rows, 5, null, { uniform: at(1.05, 2), random: at(0.2) });
    expect(s.intervals).toHaveLength(2);
    expect(s.intervals[0]!.sampledBy).toEqual(['uniform']);
    expect(s.intervals[1]!.sampledBy).toEqual([]);
    expect(s.framesObserved).toBe(41);
    expect(s.resolution.medianSec).toBeCloseTo(0.1);
    expect(s.unmeasured).toHaveLength(1);
    expect(s.unmeasured[0]!.start).toBeCloseTo(4);
    expect(s.unmeasured[0]!.end).toBe(5);
  });

  it('has no frames, intervals or measured time before the first comparison', () => {
    const s = summarizeChange([], 5, null, {});
    expect(s.framesObserved).toBe(0);
    expect(s.intervals).toEqual([]);
    expect(s.unmeasured).toEqual([{ start: 0, end: 5 }]);
  });
});

describe('curveColumns', () => {
  it('keeps each column’s highest score and leaves unmeasured columns empty', () => {
    const cols = curveColumns(rows, 0, 8, 8);
    expect(cols.slice(0, 4)).toEqual([0.005, 0.5, 0.005, 0.5]);
    expect(cols.slice(4)).toEqual([null, null, null, null]);
  });

  it('spreads one comparison over every column it spans when zoomed in', () => {
    expect(curveColumns([{ from: 1, to: 2, score: 0.3 }], 1, 1, 4)).toEqual([0.3, 0.3, 0.3, 0.3]);
  });
});

describe('coarse comparisons in the summary', () => {
  it('reports them apart from intervals and leaves them out of the curve', () => {
    const rows = [
      { from: 0, to: 0.1, score: 0.01 },
      { from: 0.1, to: 0.2, score: 0.01 },
      { from: 0.2, to: 1.2, score: 0.4 },
      { from: 1.2, to: 1.3, score: 0.01 },
    ];
    const s = summarizeChange(rows, 1.3, 1.3, {});
    expect(s.coarse).toEqual([{ start: 0.2, end: 1.2 }]);
    expect(s.coarseLimitSec).toBeCloseTo(0.4);
    expect(s.intervals).toEqual([]);
    expect(s.unmeasured).toEqual([]);
    const cols = curveColumns(rows, 0, 1.3, 13, s.coarseLimitSec!);
    expect(cols.slice(2, 12).every((c) => c === null)).toBe(true);
  });
});
