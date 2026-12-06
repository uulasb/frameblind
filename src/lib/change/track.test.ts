import { describe, expect, it } from 'vitest';
import {
  changeIntervals,
  changeThreshold,
  coarseLimit,
  coarseSpans,
  hasTimestampInside,
  lumaOf,
  meanAbsDiff,
  measuredSpans,
  temporalResolution,
  unmeasuredSpans,
  type ChangeRow,
} from './track';

const rows = (scores: number[], step = 0.1, from = 0): ChangeRow[] =>
  scores.map((score, i) => ({ from: from + i * step, to: from + (i + 1) * step, score }));

describe('scores', () => {
  it('measures luma with Rec. 601 weights', () => {
    expect([...lumaOf([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255])].map(Math.round)).toEqual([
      76, 150, 29,
    ]);
  });

  it('scales the mean absolute difference to 0..1', () => {
    const black = new Float32Array(4);
    const white = new Float32Array(4).fill(255);
    expect(meanAbsDiff(black, white)).toBe(1);
    expect(meanAbsDiff(black, black)).toBe(0);
    expect(meanAbsDiff(black, new Float32Array([255, 0, 0, 0]))).toBeCloseTo(0.25);
  });
});

describe('changeThreshold', () => {
  it('sits well above steady motion and never below the floor', () => {
    const t = changeThreshold([0.01, 0.012, 0.011, 0.01, 0.3]);
    expect(t.median).toBe(0.011);
    expect(t.value).toBeCloseTo(Math.max(0.02, 0.011 + 6 * 1.4826 * 0.001));
    expect(t.value).toBe(0.02);
    expect(changeThreshold([0.1, 0.2, 0.3]).value).toBeCloseTo(0.2 + 6 * 1.4826 * 0.1);
  });

  it('is the floor with no scores', () => {
    expect(changeThreshold([]).value).toBe(0.02);
  });
});

describe('changeIntervals', () => {
  it('merges comparisons that follow each other and keeps the peak', () => {
    const r = rows([0, 0.3, 0.5, 0, 0.4]);
    const found = changeIntervals(r, 0.2);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({ peak: 0.5 });
    expect(found[0]!.start).toBeCloseTo(0.1);
    expect(found[0]!.end).toBeCloseTo(0.3);
    expect(found[1]!.start).toBeCloseTo(0.4);
  });

  it('does not merge across a gap in the measurements', () => {
    const r = [
      { from: 0, to: 0.1, score: 1 },
      { from: 0.5, to: 0.6, score: 1 },
    ];
    expect(changeIntervals(r, 0.5)).toHaveLength(2);
  });
});

describe('measured and unmeasured spans', () => {
  it('tells unscanned time from scanned time with low change', () => {
    const r = [...rows([0, 0, 0], 0.5), ...rows([0, 0], 0.5, 3)];
    expect(measuredSpans(r)).toEqual([
      { start: 0, end: 1.5 },
      { start: 3, end: 4 },
    ]);
    expect(unmeasuredSpans(r, 5)).toEqual([
      { start: 1.5, end: 3 },
      { start: 4, end: 5 },
    ]);
  });

  it('counts the tail after the last frame as measured once the scan reached the end', () => {
    const r = rows([0, 0], 0.5);
    expect(unmeasuredSpans(r, 1.02, 1)).toEqual([]);
    expect(unmeasuredSpans(r, 1.02)).toHaveLength(1);
    expect(unmeasuredSpans([], 2)).toEqual([{ start: 0, end: 2 }]);
  });

  it('keeps a tail longer than the allowed gap unscanned even when playback ended', () => {
    const r = rows([0, 0], 0.5);
    expect(unmeasuredSpans(r, 1.02, 1, 0.25)).toEqual([]);
    expect(unmeasuredSpans(r, 2, 1, 0.25)).toEqual([{ start: 1, end: 2 }]);
  });
});

describe('temporalResolution and coverage', () => {
  it('reports the median and largest gap between measured frames', () => {
    const r = [
      { from: 0, to: 0.1, score: 0 },
      { from: 0.1, to: 0.2, score: 0 },
      { from: 0.2, to: 0.6, score: 0 },
    ];
    const res = temporalResolution(r);
    expect(res.medianSec).toBeCloseTo(0.1);
    expect(res.maxSec).toBeCloseTo(0.4);
    expect(temporalResolution([])).toEqual({ medianSec: null, maxSec: null });
  });

  it('uses half-open intervals for timestamps inside', () => {
    expect(hasTimestampInside([1], { start: 1, end: 2 })).toBe(true);
    expect(hasTimestampInside([2], { start: 1, end: 2 })).toBe(false);
  });
});

describe('coarse comparisons', () => {
  // 0.1 s frame gaps, then one comparison over 1 s where the browser presented nothing.
  const rows: ChangeRow[] = [
    { from: 0, to: 0.1, score: 0.01 },
    { from: 0.1, to: 0.2, score: 0.01 },
    { from: 0.2, to: 1.2, score: 0.4 },
    { from: 1.2, to: 1.3, score: 0.01 },
    { from: 1.3, to: 1.4, score: 0.5 },
  ];
  it('marks comparisons far longer than the usual gap, never shorter than the minimum', () => {
    expect(coarseLimit(rows)).toBeCloseTo(0.4);
    expect(coarseSpans(rows, coarseLimit(rows))).toEqual([{ start: 0.2, end: 1.2 }]);
    expect(coarseLimit([{ from: 0, to: 0.01, score: 0 }])).toBe(0.25);
    expect(coarseLimit([])).toBe(Infinity);
  });
  it('leaves coarse comparisons out of the intervals', () => {
    expect(changeIntervals(rows, 0.1, coarseLimit(rows))).toEqual([
      { start: 1.3, end: 1.4, peak: 0.5 },
    ]);
    expect(changeIntervals(rows, 0.1)).toHaveLength(2);
  });
});
