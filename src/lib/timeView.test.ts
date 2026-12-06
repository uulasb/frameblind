import { describe, expect, it } from 'vitest';
import {
  clampView,
  fitView,
  fractionOf,
  minSpanFor,
  mixViews,
  panBy,
  reveal,
  rulerTicks,
  timeAtFraction,
  viewOfRange,
  zoomAbout,
} from './timeView';

const D = 12;
const MIN = 0.4;

describe('time view', () => {
  it('maps timestamps linearly and inverts exactly', () => {
    const v = { start: 5.25, span: 3 };
    expect(fractionOf(v, 5.25)).toBe(0);
    expect(fractionOf(v, 8.25)).toBe(1);
    expect(fractionOf(v, 6.75)).toBeCloseTo(0.5, 12);
    for (const t of [0, 5.3, 6.319, 7.497, 11.25]) {
      expect(timeAtFraction(v, fractionOf(v, t))).toBeCloseTo(t, 9);
    }
    // Equal time differences are equal distances anywhere in the view: no distortion.
    expect(fractionOf(v, 6) - fractionOf(v, 5.5)).toBeCloseTo(
      fractionOf(v, 8) - fractionOf(v, 7.5),
      12,
    );
  });

  it('keeps the anchor fixed on screen while zooming', () => {
    const v = { start: 2, span: 8 };
    const anchor = 7.3;
    const before = fractionOf(v, anchor);
    const zoomed = zoomAbout(v, 2, anchor, D, MIN);
    expect(zoomed.span).toBe(4);
    expect(fractionOf(zoomed, anchor)).toBeCloseTo(before, 12);
    const back = zoomAbout(zoomed, 0.5, anchor, D, MIN);
    expect(back.start).toBeCloseTo(v.start, 9);
    expect(back.span).toBeCloseTo(v.span, 9);
  });

  it('stops at the shortest span and at the whole clip', () => {
    let v = fitView(D);
    for (let i = 0; i < 40; i++) v = zoomAbout(v, 1.5, 7.5, D, MIN);
    expect(v.span).toBe(MIN);
    expect(v.start).toBeGreaterThanOrEqual(0);
    expect(v.start + v.span).toBeLessThanOrEqual(D + 1e-9);
    for (let i = 0; i < 40; i++) v = zoomAbout(v, 1 / 1.5, 7.5, D, MIN);
    expect(v).toEqual({ start: 0, span: D });
  });

  it('never pans or clamps outside the clip', () => {
    expect(panBy({ start: 1, span: 3 }, -5, D, MIN).start).toBe(0);
    expect(panBy({ start: 1, span: 3 }, 50, D, MIN).start).toBe(9);
    expect(clampView({ start: -3, span: 100 }, D, MIN)).toEqual({ start: 0, span: D });
    expect(clampView({ start: 11.9, span: 0.01 }, D, MIN)).toEqual({ start: 11.6, span: MIN });
  });

  it('frames an interval with context around it', () => {
    const v = viewOfRange(7.3, 7.7, D, MIN);
    expect(v.span).toBeCloseTo(1.6, 9);
    expect(fractionOf(v, 7.5)).toBeCloseTo(0.5, 9);
    // A zero-length interval still gets the shortest span, and the clip's end is respected.
    expect(viewOfRange(11.9, 11.9, D, MIN)).toEqual({ start: 11.6, span: MIN });
  });

  it('reveals a timestamp with the smallest shift', () => {
    const v = { start: 4, span: 2 };
    expect(reveal(v, 5, D, MIN)).toBe(v);
    expect(reveal(v, 7, D, MIN).start).toBeCloseTo(7 + 0.16 - 2, 9);
    expect(reveal(v, 3, D, MIN).start).toBeCloseTo(3 - 0.16, 9);
    expect(reveal(v, 0, D, MIN).start).toBe(0);
  });

  it('holds a shared anchor still while moving between views', () => {
    const from = { start: 0, span: 12 };
    const to = zoomAbout(from, 8, 7.5, D, MIN);
    const at = fractionOf(from, 7.5);
    for (const p of [0.1, 0.35, 0.6, 0.9]) {
      expect(fractionOf(mixViews(from, to, p), 7.5)).toBeCloseTo(at, 9);
    }
    expect(mixViews(from, to, 1)).toBe(to);
    expect(mixViews(from, to, 0)).toEqual(from);
  });

  it('derives the shortest span from the frame period', () => {
    expect(minSpanFor(12, 1 / 30)).toBeCloseTo(0.4, 9);
    expect(minSpanFor(12, null)).toBeCloseTo(0.4, 9);
    expect(minSpanFor(0.1, 1 / 30)).toBe(0.1);
    expect(minSpanFor(3600, 1 / 240)).toBe(0.25);
  });

  it('puts ruler ticks on round timestamps inside the view', () => {
    const whole = rulerTicks(fitView(D), 12);
    expect(whole.step).toBe(1);
    expect(whole.major).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(whole.decimals).toBe(0);

    const close = rulerTicks({ start: 7.13, span: 0.8 }, 12);
    expect(close.step).toBe(0.1);
    expect(close.major).toEqual([7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9]);
    expect(close.minor).toContain(7.14);
    expect([...close.major, ...close.minor].every((t) => t >= 7.13 && t <= 7.93 + 1e-9)).toBe(true);

    // Labels must be able to print every tick exactly, or 7.25 would read as 7.3.
    const quarter = rulerTicks({ start: 6.7, span: 1.6 }, 12);
    expect(quarter.step).toBe(0.25);
    expect(quarter.decimals).toBe(2);
    expect(rulerTicks({ start: 6, span: 5 }, 12).decimals).toBe(1);
    expect(rulerTicks({ start: 7, span: 0.4 }, 12).decimals).toBe(2);

    const hour = rulerTicks(fitView(3600), 12);
    expect(hour.step).toBe(300);
    expect(hour.major[hour.major.length - 1]).toBe(3600);
  });
});
