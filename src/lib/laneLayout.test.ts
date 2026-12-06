import { describe, expect, it } from 'vitest';
import { layoutLane } from './laneLayout';
import { exposeLane } from './laneLayout';

const base = { laneWidth: 1000, maxWidth: 100, minWidth: 20, gap: 2 };
const centres = (l: ReturnType<typeof layoutLane>) => l.lefts.map((x) => x + l.width / 2);
const noOverlap = (l: ReturnType<typeof layoutLane>, gap: number) =>
  l.lefts.every((x, i) => i === 0 || x - l.lefts[i - 1]! >= l.width + gap - 1e-6);
const inside = (l: ReturnType<typeof layoutLane>, laneWidth: number) =>
  l.lefts.every((x) => x >= -1e-6 && x + l.width <= laneWidth + 1e-6);

describe('layoutLane', () => {
  it('leaves well-spaced samples centred on their exact positions', () => {
    const anchors = [100, 300, 500, 700, 900];
    const l = layoutLane({ ...base, anchors });
    expect(l.width).toBe(100);
    expect(centres(l)).toEqual(anchors);
    expect(l.overlapping).toBe(false);
  });

  it('pushes a cluster apart symmetrically around its mean', () => {
    const l = layoutLane({ ...base, anchors: [490, 500, 510] });
    expect(noOverlap(l, base.gap)).toBe(true);
    expect(centres(l)[1]).toBeCloseTo(500, 6);
    expect(centres(l)[0]).toBeCloseTo(500 - 102, 6);
    expect(centres(l)[2]).toBeCloseTo(500 + 102, 6);
  });

  it('keeps sample order and never overlaps, whatever the clustering', () => {
    const anchors = [3, 4, 5, 220, 221, 400, 640, 641, 642, 643, 998, 999];
    const l = layoutLane({ ...base, anchors, maxWidth: 80 });
    expect(noOverlap(l, base.gap)).toBe(true);
    expect(inside(l, base.laneWidth)).toBe(true);
    expect([...l.lefts].sort((a, b) => a - b)).toEqual(l.lefts);
  });

  it('keeps thumbnails inside the lane at both ends', () => {
    const l = layoutLane({ ...base, anchors: [0, 1000] });
    expect(l.lefts[0]).toBe(0);
    expect(l.lefts[1]).toBe(900);
  });

  it('shrinks thumbnails so a full budget still fits side by side', () => {
    const anchors = Array.from({ length: 32 }, (_, i) => ((i + 0.5) * 1000) / 32);
    const l = layoutLane({ ...base, anchors });
    expect(l.width).toBe(29);
    expect(l.overlapping).toBe(false);
    expect(noOverlap(l, base.gap)).toBe(true);
    expect(inside(l, base.laneWidth)).toBe(true);
  });

  it('falls back to an even, ordered spread when the lane is too narrow', () => {
    const anchors = Array.from({ length: 32 }, (_, i) => i * 9);
    const l = layoutLane({ ...base, anchors, laneWidth: 280 });
    expect(l.overlapping).toBe(true);
    expect(l.width).toBe(20);
    expect(l.lefts[0]).toBe(0);
    expect(l.lefts[31]).toBeCloseTo(260, 6);
    expect(inside(l, 280)).toBe(true);
  });

  it('handles empty input and an unmeasured lane', () => {
    expect(layoutLane({ ...base, anchors: [] }).lefts).toEqual([]);
    expect(layoutLane({ ...base, anchors: [10], laneWidth: 0 }).lefts).toEqual([]);
  });
});

describe('exposeLane', () => {
  const base = { laneWidth: 800, fullWidth: 60, minWidth: 5, share: 0.5 };

  it('centres every window on its sample', () => {
    const out = exposeLane({ ...base, anchors: [100, 300, 500, 700] });
    out.forEach((w, i) => expect(w.left + w.width / 2).toBeCloseTo(100 + i * 200));
    expect(out.every((w) => w.width === 60 && !w.cropped)).toBe(true);
  });

  it('narrows crowded windows and leaves at least half the gap as film', () => {
    const anchors = [100, 140, 150, 400];
    const out = exposeLane({ ...base, anchors });
    expect(out.map((w) => w.width)).toEqual([20, 5, 5, 60]);
    expect(out.map((w) => w.cropped)).toEqual([true, true, true, false]);
    for (let i = 1; i < out.length; i++) {
      const film = out[i]!.left - (out[i - 1]!.left + out[i - 1]!.width);
      expect(film).toBeGreaterThanOrEqual((anchors[i]! - anchors[i - 1]!) * 0.5 - 1e-9);
    }
  });

  it('never narrows below the minimum, even for coincident samples', () => {
    const out = exposeLane({ ...base, anchors: [200, 200, 201] });
    expect(out.every((w) => w.width === 5)).toBe(true);
  });

  it('clips a window at the ends of the lane without moving it', () => {
    const [first, last] = exposeLane({ ...base, anchors: [10, 795] });
    expect(first).toEqual({ left: 0, width: 40, cropped: false });
    expect(last!.left).toBe(765);
    expect(last!.left + last!.width).toBe(800);
  });

  it('gives a lone sample a whole frame and handles an empty lane', () => {
    expect(exposeLane({ ...base, anchors: [400] })).toEqual([
      { left: 370, width: 60, cropped: false },
    ]);
    expect(exposeLane({ ...base, anchors: [] })).toEqual([]);
    expect(exposeLane({ ...base, laneWidth: 0, anchors: [1] })).toEqual([]);
  });
});
