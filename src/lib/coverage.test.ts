import { describe, expect, it } from 'vitest';
import {
  eventCoverage,
  firstMissingLane,
  gapStats,
  hasDuration,
  isInsideEvent,
  normalizeEvent,
  sampledDurationFraction,
} from './coverage';

describe('eventCoverage', () => {
  const times = [1, 3, 5, 7];

  it('reports no coverage when no timestamp is inside', () => {
    const c = eventCoverage(times, { start: 3.2, end: 4.6 })!;
    expect(c.hasTimestampInside).toBe(false);
    expect(c.insideCount).toBe(0);
    expect(c.nearestIndex).toBe(1);
    expect(c.nearestDistance).toBeCloseTo(0.2, 6);
    expect(c.eventDuration).toBeCloseTo(1.4, 6);
  });

  it('counts timestamps in the half-open interval [start, end)', () => {
    expect(eventCoverage(times, { start: 3, end: 5 })!.insideIndices).toEqual([1]);
    expect(eventCoverage(times, { start: 2.9, end: 3.1 })!.nearestDistance).toBe(0);
  });

  describe('boundaries', () => {
    const event = { start: 7.3, end: 7.7 };
    const inside = (t: number) => eventCoverage([t], event)!.hasTimestampInside;

    it('includes a timestamp exactly at the start', () => {
      expect(inside(7.3)).toBe(true);
      expect(isInsideEvent(7.3, event)).toBe(true);
    });

    it('includes a timestamp just before the end', () => {
      expect(inside(7.699999)).toBe(true);
      expect(isInsideEvent(7.699999, event)).toBe(true);
    });

    it('excludes a timestamp exactly at the end, and says it sits on the end', () => {
      expect(inside(7.7)).toBe(false);
      expect(isInsideEvent(7.7, event)).toBe(false);
      expect(eventCoverage([7.7], event)).toMatchObject({
        nearestIndex: 0,
        nearestDistance: 0,
        nearestAtEnd: true,
      });
    });

    it('excludes timestamps before the start and after the end', () => {
      expect(inside(7.299999)).toBe(false);
      expect(inside(7.700001)).toBe(false);
      expect(eventCoverage([7.8], event)).toMatchObject({ nearestAtEnd: false });
      expect(eventCoverage([7.8], event)!.nearestDistance).toBeCloseTo(0.1, 6);
    });

    it('does not report the end when another sample is inside', () => {
      expect(eventCoverage([7.5, 7.7], event)).toMatchObject({
        insideIndices: [0],
        nearestAtEnd: false,
      });
    });
  });

  it('states no coverage for an event with no duration', () => {
    expect(hasDuration({ start: 5, end: 5 })).toBe(false);
    expect(hasDuration({ start: 5, end: 5.001 })).toBe(true);
    expect(eventCoverage(times, { start: 5, end: 5 })).toBeNull();
    expect(isInsideEvent(5, { start: 5, end: 5 })).toBe(false);
    expect(isInsideEvent(5, null)).toBe(false);
  });

  it('accepts reversed intervals', () => {
    expect(eventCoverage(times, { start: 5.5, end: 4.5 })!.insideIndices).toEqual([2]);
    expect(isInsideEvent(4.5, { start: 5.5, end: 4.5 })).toBe(true);
    expect(isInsideEvent(5.5, { start: 5.5, end: 4.5 })).toBe(false);
  });

  it('handles events before the first and after the last sample', () => {
    expect(eventCoverage(times, { start: 0, end: 0.5 })!.nearestIndex).toBe(0);
    expect(eventCoverage(times, { start: 8, end: 9 })).toMatchObject({
      nearestIndex: 3,
      nearestDistance: 1,
    });
  });

  it('handles an empty sample list', () => {
    expect(eventCoverage([], { start: 1, end: 2 })).toMatchObject({
      hasTimestampInside: false,
      nearestIndex: null,
      nearestDistance: null,
    });
  });
});

describe('gapStats', () => {
  it('includes the leading and trailing unsampled segments', () => {
    const g = gapStats([1, 3, 8], 10);
    expect(g.segments.map((s) => s.length)).toEqual([1, 2, 5, 2]);
    expect(g.intervals).toEqual([2, 5]);
    expect(g.largest).toEqual({ start: 3, end: 8, length: 5 });
    expect(g).toMatchObject({ meanInterval: 3.5, minInterval: 2, maxInterval: 5 });
  });

  it('can pick the leading segment as the largest', () => {
    expect(gapStats([9, 9.5], 10).largest).toEqual({ start: 0, end: 9, length: 9 });
  });

  it('handles a single sample and no samples', () => {
    expect(gapStats([4], 10)).toMatchObject({ intervals: [], meanInterval: null });
    expect(gapStats([], 10).largest).toEqual({ start: 0, end: 10, length: 10 });
  });
});

describe('normalizeEvent', () => {
  it('orders and clamps the interval to the clip', () => {
    expect(normalizeEvent({ start: 12, end: -1 }, 10)).toEqual({ start: 0, end: 10 });
    expect(normalizeEvent({ start: 2, end: 3, label: 'x' }, 10)).toEqual({
      start: 2,
      end: 3,
      label: 'x',
    });
  });
});

describe('sampledDurationFraction', () => {
  it('is samples × frame period over duration', () => {
    expect(sampledDurationFraction(8, 10, 1 / 30)).toBeCloseTo(8 / 300, 9);
  });
  it('is capped at 1 and null without a frame period', () => {
    expect(sampledDurationFraction(32, 0.5, 1 / 30)).toBe(1);
    expect(sampledDurationFraction(8, 10, null)).toBeNull();
  });
});

describe('firstMissingLane', () => {
  const event = { start: 1, end: 2 };
  it('names only the first lane that misses the event', () => {
    const lanes = [
      { id: 'a', times: [0.5, 2.5] },
      { id: 'b', times: [0.2, 3] },
    ];
    expect(firstMissingLane(lanes, event)).toBe('a');
  });
  it('skips lanes that cover the event, and an end on the excluded bound misses', () => {
    expect(
      firstMissingLane(
        [
          { id: 'a', times: [1] },
          { id: 'b', times: [2] },
        ],
        event,
      ),
    ).toBe('b');
  });
  it('is null when every lane covers it, with no event or with an event of no duration', () => {
    expect(firstMissingLane([{ id: 'a', times: [1.5] }], event)).toBeNull();
    expect(firstMissingLane([{ id: 'a', times: [0] }], null)).toBeNull();
    expect(firstMissingLane([{ id: 'a', times: [0] }], { start: 1, end: 1 })).toBeNull();
  });
});
