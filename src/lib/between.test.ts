import { describe, expect, it } from 'vitest';
import {
  LABEL_SLOT,
  slotWidth,
  betweenItems,
  betweenSpan,
  gapCount,
  gapIndexAt,
  gapMiddle,
  lastVideoFrame,
  openingTarget,
  resolveSpan,
  spanContext,
  stepTarget,
} from './between';
import { uniformStrategy } from './sampling';
import { resolveSamples, type Sample } from './sampling/overrides';
import type { EventInterval } from './coverage';

const FLASH = { start: 7.3, end: 7.7 };
const sampled = (budget: number): Sample[] =>
  resolveSamples(
    uniformStrategy.sample({ duration: 12, budget }, uniformStrategy.defaultConfig),
    [],
  );

describe('betweenSpan', () => {
  it('brackets the event with the last sample before it and the first at or after its end', () => {
    // 8 midpoints over 12 s: #5 at 6.75 s and #6 at 8.25 s, neither inside the flash.
    const span = betweenSpan(sampled(8), 12, FLASH, null)!;
    expect([span.from?.index, span.to?.index, span.start, span.end]).toEqual([4, 5, 6.75, 8.25]);
    expect(span.reason).toBe('event');
  });

  it('keeps samples inside the event within the span', () => {
    // 4 midpoints: 1.5, 4.5, 7.5, 10.5. The span runs 4.5–10.5 and holds 7.5.
    const span = betweenSpan(sampled(4), 12, FLASH, null)!;
    expect([span.start, span.end]).toEqual([4.5, 10.5]);
  });

  it('runs to the ends of the clip when no sample lies beyond the event', () => {
    const one = resolveSamples([5], []);
    expect(betweenSpan(one, 12, { start: 1, end: 2 }, null)).toMatchObject({
      from: null,
      start: 0,
      end: 5,
    });
    expect(betweenSpan(one, 12, { start: 8, end: 9 }, null)).toMatchObject({
      to: null,
      start: 5,
      end: 12,
    });
  });

  it('a sample exactly on the event end closes the span, since the end is excluded', () => {
    const s = resolveSamples([7, 7.7], []);
    expect(betweenSpan(s, 12, FLASH, null)).toMatchObject({ start: 7, end: 7.7 });
  });

  it('without an event of some duration, looks into the gap after the selected sample', () => {
    const s = sampled(8);
    expect(betweenSpan(s, 12, { start: 3, end: 3 }, s[2]!)).toMatchObject({
      reason: 'gap',
      start: 3.75,
      end: 5.25,
    });
    expect(betweenSpan(s, 12, null, null)).toBeNull();
  });
});

const at = (...times: number[]): Sample[] =>
  times.map((time, index) => ({
    index,
    time,
    baseIndex: index,
    manual: false,
    algorithmTime: time,
  }));
const gapBetween = (a: number, b: number, duration = 12) => {
  const s = at(a, b);
  return { s, span: resolveSpan(s, duration, null, { kind: 'moment', time: (a + b) / 2 }) };
};

describe('context in a gap', () => {
  it('fills a gap with one timestamp per frame no sample shows, when they fit', () => {
    // 7.3 to 7.7 s is 12 frames at 30 fps; the samples show the frames at each end.
    const { span } = gapBetween(7.3, 7.7);
    const c = spanContext(span, null, 20, 1 / 30).map((x) => x.time);
    expect(c).toHaveLength(11);
    expect(c[0]).toBeCloseTo(7.3 + 1 / 30, 6);
    expect(c.at(-1)).toBeCloseTo(7.7 - 1 / 30, 6);
  });

  it('keeps neighbours and samples at least a frame period apart, even with an estimated period', () => {
    for (const period of [1 / 30, 1 / 29.85, 1 / 24, 1 / 60]) {
      const { span } = gapBetween(6.75, 8.25);
      const c = spanContext(span, null, 40, period).map((x) => x.time);
      const all = [6.75, ...c, 8.25];
      for (let k = 1; k < all.length; k++)
        expect(all[k]! - all[k - 1]!).toBeGreaterThanOrEqual(period - 1e-6);
    }
  });

  it('spreads the asked-for number evenly when the frame rate is unknown, off the samples', () => {
    const { span } = gapBetween(2, 4);
    expect(spanContext(span, null, 4, null)).toEqual([
      { time: 2.25 },
      { time: 2.75 },
      { time: 3.25 },
      { time: 3.75 },
    ]);
  });

  it('returns nothing for a gap with no frame of its own', () => {
    expect(spanContext(gapBetween(1, 1 + 1.9 / 30).span, null, 4, 1 / 30)).toEqual([]);
  });
});

describe('betweenItems', () => {
  it('keeps samples as samples, marks the event, and never lets context replace a sample', () => {
    const s = sampled(4);
    const span = betweenSpan(s, 12, FLASH, null)!;
    const items = betweenItems(span, s, [{ time: 7.5 }, { time: 7.6 }], FLASH);
    expect(items.map((i) => [i.kind, i.time, i.inside])).toEqual([
      ['sample', 4.5, false],
      ['sample', 7.5, true],
      ['context', 7.6, true],
      ['sample', 10.5, false],
    ]);
  });
});

describe('spanContext', () => {
  it('puts half the context frames inside the event and splits the rest around it', () => {
    const span = betweenSpan(sampled(8), 12, FLASH, null)!;
    const c = spanContext(span, FLASH, 6, 1 / 30);
    const inside = c.filter((x) => x.time >= 7.3 && x.time < 7.7);
    expect(inside).toHaveLength(3);
    expect(c.filter((x) => x.time < 7.3)).toHaveLength(1);
    expect(c.filter((x) => x.time >= 7.7)).toHaveLength(2);
    for (const x of c) expect(x.time > span.start && x.time < span.end).toBe(true);
    expect([...c].sort((a, b) => a.time - b.time)).toEqual(c);
  });

  it('spreads them over the whole gap when there is no event', () => {
    const s = sampled(8);
    const span = betweenSpan(s, 12, null, s[2]!)!;
    expect(spanContext(span, null, 4, null)).toEqual(
      [3.9375, 4.3125, 4.6875, 5.0625].map((time) => ({ time })),
    );
  });
});

describe('targets', () => {
  const s = sampled(8); // 0.75, 2.25, … 11.25
  const at = (time: number) => ({ kind: 'moment' as const, time });

  it('numbers gaps from the start of the clip to the end, both ends included', () => {
    expect(gapCount(s)).toBe(9);
    expect(resolveSpan(s, 12, null, at(0.2))).toMatchObject({
      from: null,
      start: 0,
      end: 0.75,
      gap: 0,
    });
    expect(resolveSpan(s, 12, null, at(11.9))).toMatchObject({
      to: null,
      start: 11.25,
      end: 12,
      gap: 8,
    });
    expect(gapMiddle(s, 12, 99)).toBe(11.625);
  });

  it('finds the gap that contains a time; a sample starts its gap', () => {
    expect(gapIndexAt(s, 0)).toBe(0);
    expect(gapIndexAt(s, 0.75)).toBe(1);
    expect(gapIndexAt(s, 7.5)).toBe(5);
    expect(gapIndexAt(s, 12)).toBe(8);
  });

  it('opens on the event, else after the selected sample, else on the longest gap', () => {
    expect(openingTarget(s, 12, FLASH, s[0]!)).toEqual({ kind: 'event', time: 7.5 });
    expect(openingTarget(s, 12, { start: 3, end: 3 }, s[2]!)).toEqual(at(4.5));
    const uneven = resolveSamples([1, 2, 9], []);
    expect(openingTarget(uneven, 12, null, null)).toEqual(at(5.5));
  });

  it('an event target with no event of some duration shows the gap where the event was', () => {
    const span = resolveSpan(s, 12, { start: 3, end: 3 }, { kind: 'event', time: 7.5 });
    expect(span).toMatchObject({ reason: 'gap', start: 6.75, end: 8.25, inner: [] });
  });

  it('a gap is bounded by consecutive samples: never a sample strictly inside', () => {
    for (const budget of [2, 3, 7, 8, 16, 32]) {
      const ss = sampled(budget);
      for (let t = 0; t < 12; t += 0.37) {
        const span = resolveSpan(ss, 12, null, at(t));
        expect(ss.filter((x) => x.time > span.start && x.time < span.end)).toEqual([]);
        expect(t >= span.start && t <= span.end).toBe(true);
      }
    }
  });

  it('keeps the same moment when the budget changes, not the same gap number', () => {
    // Gap 6 of 8 midpoints is 8.25–9.75; the moment 9 s lies in another gap number at 5 or 16.
    const t = gapMiddle(s, 12, 6);
    expect(t).toBe(9);
    for (const budget of [5, 7, 16]) {
      const span = resolveSpan(sampled(budget), 12, null, at(t));
      expect(span.start <= t && t < span.end).toBe(true);
    }
    expect(resolveSpan(sampled(16), 12, null, at(t)).gap).not.toBe(6);
  });

  it('follows a sample moved by hand: the gap is re-bounded around the same moment', () => {
    const moved = resolveSamples(
      uniformStrategy.sample({ duration: 12, budget: 8 }, uniformStrategy.defaultConfig),
      [{ baseIndex: 6, time: 8.8 }],
    );
    expect(resolveSpan(moved, 12, null, at(9))).toMatchObject({ start: 8.8, end: 11.25 });
  });

  it('steps to the gap just outside the stretch, by its middle', () => {
    const gap = resolveSpan(s, 12, null, at(9));
    expect(stepTarget(s, 12, gap, 1)).toEqual(at(10.5));
    expect(stepTarget(s, 12, gap, -1)).toEqual(at(7.5));
    // From an event that holds a sample, the next gap is past its outer sample.
    const four = sampled(4); // 1.5, 4.5, 7.5, 10.5
    const ev = resolveSpan(four, 12, FLASH, { kind: 'event', time: 7.5 });
    expect(stepTarget(four, 12, ev, 1)).toEqual(at(11.25));
    expect(stepTarget(four, 12, ev, -1)).toEqual(at(3));
  });
});

describe('stepping past gaps with no length', () => {
  // A sample at 0 s, as an inclusive strategy or a hand-moved sample leaves, and two samples
  // at one time: the gaps before and between them hold no moment.
  const s = resolveSamples(
    uniformStrategy.sample({ duration: 12, budget: 4 }, uniformStrategy.defaultConfig),
    [
      { baseIndex: 0, time: 0 },
      { baseIndex: 2, time: 4.5 },
    ],
  ); // 0, 4.5, 4.5, 10.5
  const at = (time: number) => ({ kind: 'moment', time }) as const;

  it('has no gap before the first one with a length', () => {
    const first = resolveSpan(s, 12, null, at(1));
    expect([first.start, first.end, first.gap]).toEqual([0, 4.5, 1]);
    expect(stepTarget(s, 12, first, -1)).toBeNull();
  });

  it('steps over two samples at one time to the next gap that has a length', () => {
    const first = resolveSpan(s, 12, null, at(1));
    const next = stepTarget(s, 12, first, 1)!;
    expect(next).toEqual(at(7.5));
    const span = resolveSpan(s, 12, null, next);
    expect([span.start, span.end]).toEqual([4.5, 10.5]);
    expect(stepTarget(s, 12, span, -1)).toEqual(at(2.25));
    const last = resolveSpan(s, 12, null, stepTarget(s, 12, span, 1)!);
    expect([last.start, last.end]).toEqual([10.5, 12]);
    expect(stepTarget(s, 12, last, 1)).toBeNull();
  });
});

describe('context frames in a short gap', () => {
  it('asking for more never leaves fewer frames once those near a sample are left out', () => {
    const period = 1 / 30;
    const s = resolveSamples(
      uniformStrategy.sample({ duration: 12, budget: 4 }, uniformStrategy.defaultConfig),
      [{ baseIndex: 2, time: 4.5 + 2.2 * period }],
    );
    const span = resolveSpan(s, 12, null, { kind: 'moment', time: 4.5 + period });
    expect(span.end - span.start).toBeCloseTo(2.2 * period, 5);
    const shown = (n: number) =>
      betweenItems(span, s, spanContext(span, null, n, period), null, period).filter(
        (i) => i.kind === 'context',
      ).length;
    expect(shown(1)).toBe(1);
    for (let n = 2; n <= 16; n++) expect(shown(n)).toBeGreaterThanOrEqual(shown(n - 1));
  });

  it('uses every frame clear of both samples, so More shows more than Fewer when there is room', () => {
    const period = 1 / 30;
    const s = resolveSamples(
      uniformStrategy.sample({ duration: 12, budget: 4 }, uniformStrategy.defaultConfig),
      [{ baseIndex: 2, time: 4.5 + 5 * period }],
    );
    const span = resolveSpan(s, 12, null, { kind: 'moment', time: 4.5 + period });
    const shown = (n: number) =>
      betweenItems(span, s, spanContext(span, null, n, period), null, period)
        .filter((i) => i.kind === 'context')
        .map((i) => i.time);
    // Five periods between the samples leave the four frames between theirs.
    expect(shown(16)).toHaveLength(4);
    expect(shown(2)).toHaveLength(2);
    for (const t of shown(16)) {
      expect(t - span.start).toBeGreaterThanOrEqual(period - 1e-6);
      expect(span.end - t).toBeGreaterThanOrEqual(period - 1e-6);
    }
  });
});

describe('context frames beside samples and event markers', () => {
  const period = 1 / 30;
  // 4 midpoints on 12 s: 1.5, 4.5, 7.5 and 10.5 s.
  const s = resolveSamples(
    uniformStrategy.sample({ duration: 12, budget: 4 }, uniformStrategy.defaultConfig),
    [],
  );
  const check = (span: ReturnType<typeof resolveSpan>, event: EventInterval | null) => {
    for (let n = 1; n <= 16; n++) {
      const times = spanContext(span, event, n, period).map((c) => c.time);
      const items = betweenItems(
        span,
        s,
        times.map((time) => ({ time })),
        event,
        period,
      );
      // None is left out for being a sample's frame, so none shows one.
      expect(items.filter((i) => i.kind === 'context')).toHaveLength(times.length);
      for (const t of times)
        for (const x of s) expect(Math.abs(t - x.time)).toBeGreaterThanOrEqual(period - 1e-6);
      // Neighbours across an event marker are a period apart too, so no frame is shown twice.
      for (let k = 1; k < times.length; k++)
        expect(times[k]! - times[k - 1]!).toBeGreaterThanOrEqual(period - 1e-6);
    }
  };

  it('looks into a gap exactly two periods long', () => {
    const t = resolveSamples(
      uniformStrategy.sample({ duration: 12, budget: 4 }, uniformStrategy.defaultConfig),
      [{ baseIndex: 2, time: 4.5 + 2 * period }],
    );
    const span = resolveSpan(t, 12, null, { kind: 'moment', time: 4.5 + period });
    const times = spanContext(span, null, 5, period).map((c) => c.time);
    expect(times).toHaveLength(1);
    expect(betweenItems(span, t, [{ time: times[0]! }], null, period)).toHaveLength(3);
  });

  const pair = (a: number, b: number): Sample[] =>
    [a, b].map((time, index) => ({
      index,
      time,
      baseIndex: index,
      manual: false,
      algorithmTime: time,
    }));

  it('keeps the one frame between samples two periods apart whatever the rounding', () => {
    const s = pair(1, 1 + 2 * period);
    const span = resolveSpan(s, 12, null, { kind: 'moment', time: 1 + period });
    const times = spanContext(span, null, 5, period).map((c) => c.time);
    expect(times).toHaveLength(1);
    expect(times[0]).toBeCloseTo(1 + period, 5);
    expect(betweenItems(span, s, [{ time: times[0]! }], null, period)).toHaveLength(3);
  });

  it('looks into an event shorter than a period that has room for a frame', () => {
    for (const [a, b, start, end] of [
      [1, 1.3, 1.15, 1.16],
      [1, 1.25, 1.12, 1.13],
      [1, 1.4, 1.2, 1.21],
    ] as const) {
      const s = pair(a, b);
      const ev = { start, end };
      const span = resolveSpan(s, 12, ev, { kind: 'event', time: start });
      for (const n of [1, 2, 3, 5, 8]) {
        const c = spanContext(span, ev, n, period);
        const items = betweenItems(span, s, c, ev, period);
        expect(items.filter((i) => i.kind === 'context')).toHaveLength(c.length);
        expect(items.some((i) => i.kind === 'context' && i.inside)).toBe(true);
        const t = items.map((i) => i.time);
        t.slice(1).forEach((x, k) => expect(x - t[k]!).toBeGreaterThan(period - 1e-6));
      }
    }
  });

  it('shows the first frame when the first sample is just over a period in', () => {
    const t = resolveSamples(
      uniformStrategy.sample({ duration: 12, budget: 4 }, uniformStrategy.defaultConfig),
      [{ baseIndex: 0, time: 1.25 * period }],
    );
    const span = resolveSpan(t, 12, null, { kind: 'moment', time: 0 });
    expect(span).toMatchObject({ from: null, start: 0 });
    const times = spanContext(span, null, 16, period).map((c) => c.time);
    expect(times).toHaveLength(1);
    expect(times[0]).toBeGreaterThanOrEqual(0);
    expect(times[0]).toBeLessThanOrEqual(0.25 * period);
    expect(betweenItems(span, t, [{ time: times[0]! }], null, period)).toHaveLength(2);
  });

  it('takes a sample at the clip end for the last frame it shows', () => {
    const inclusive = uniformStrategy.sample(
      { duration: 12, budget: 4 },
      { endpoints: 'inclusive' },
    );
    for (const lead of [2, 2.5, 3, 4]) {
      const t = resolveSamples(inclusive, [{ baseIndex: 2, time: 12 - lead * period }]);
      const span = resolveSpan(t, 12, null, { kind: 'moment', time: 12 - period / 2 });
      expect(span.to?.time).toBe(12);
      for (let n = 1; n <= 16; n++) {
        const times = spanContext(span, null, n, period).map((c) => c.time);
        const items = betweenItems(
          span,
          t,
          times.map((time) => ({ time })),
          null,
          period,
        );
        expect(items.filter((i) => i.kind === 'context')).toHaveLength(times.length);
        // The last frame starts a period before the end, so nothing at or after it is context.
        for (const x of times) expect(x).toBeLessThan(12 - period);
      }
    }
    // 2.4 periods before the end leave the frame before the last one unsampled.
    const late = resolveSamples(inclusive, [{ baseIndex: 2, time: 12 - 2.4 * period }]);
    const lateSpan = resolveSpan(late, 12, null, { kind: 'moment', time: 12 - period / 2 });
    expect(spanContext(lateSpan, null, 16, period)).toHaveLength(1);
    // Two periods before the end hold the sample's frame and the last one: nothing between.
    const t = resolveSamples(inclusive, [{ baseIndex: 2, time: 12 - 2 * period }]);
    const span = resolveSpan(t, 12, null, { kind: 'moment', time: 12 - period / 2 });
    expect(spanContext(span, null, 16, period)).toHaveLength(0);
    expect(
      betweenItems(span, t, [{ time: 12 - period }], null, period).filter(
        (i) => i.kind === 'context',
      ),
    ).toHaveLength(0);
  });

  it('keeps clear of a sample on either event marker', () => {
    for (const event of [
      { start: 4.5, end: 7.5 },
      { start: 7.5 - 3 * period, end: 7.5 },
      { start: 4.5, end: 4.5 + 3 * period },
    ]) {
      check(resolveSpan(s, 12, event, { kind: 'event', time: event.start }), event);
    }
  });

  it('keeps a short lead-in and the event apart by a period', () => {
    for (const lead of [0.6, 1, 1.3, 1.8, 2.4]) {
      const event = { start: 1.5 + lead * period, end: 1.5 + (lead + 3) * period };
      check(resolveSpan(s, 12, event, { kind: 'event', time: event.start }), event);
    }
  });
});

describe('event context', () => {
  const event = { start: 6, end: 12 };

  it('an event with no sample inside is one gap between consecutive samples', () => {
    const span = resolveSpan(sampled(8), 12, FLASH, { kind: 'event', time: 7.5 });
    expect(span).toMatchObject({ reason: 'event', inner: [], start: 6.75, end: 8.25, gap: 5 });
  });

  it('an event holding samples names them; they stay samples in the strip', () => {
    // The 390 px Tears of Steel case: an event over #4 spans #3 to #5, two gaps, not one.
    const s = sampled(4); // 1.5, 4.5, 7.5, 10.5
    const span = resolveSpan(s, 12, { start: 5, end: 10 }, { kind: 'event', time: 7.5 });
    expect(span.inner.map((x) => x.index)).toEqual([2]);
    expect([span.start, span.end, span.gap]).toEqual([4.5, 10.5, 2]);
    const items = betweenItems(
      span,
      s,
      spanContext(span, { start: 5, end: 10 }, 8, 1 / 24),
      {
        start: 5,
        end: 10,
      },
      1 / 24,
    );
    expect(items.filter((i) => i.kind === 'sample').map((i) => i.time)).toEqual([4.5, 7.5, 10.5]);
  });

  it('shares context between the gaps inside an event and never places it on a sample', () => {
    const s = sampled(16); // every 0.75 s from 0.375
    const span = resolveSpan(s, 12, event, { kind: 'event', time: 9 });
    expect(span.inner.length).toBe(8);
    const c = spanContext(span, event, 20, 1 / 30);
    for (const x of c) expect(s.some((y) => Math.abs(y.time - x.time) < 1 / 30)).toBe(false);
    // With enough frames, every gap inside the event gets at least one.
    const cuts = [6, ...span.inner.map((x) => x.time), 12];
    for (let k = 1; k < cuts.length; k++)
      expect(c.some((x) => x.time > cuts[k - 1]! && x.time < cuts[k]!)).toBe(true);
  });

  it('leaves out a context time within a frame period of a sample', () => {
    const s = resolveSamples([2, 4], []);
    const span = resolveSpan(s, 12, null, { kind: 'moment', time: 3 });
    const items = betweenItems(
      span,
      s,
      [{ time: 2.01 }, { time: 3 }, { time: 3.99 }],
      null,
      1 / 30,
    );
    expect(items.map((i) => [i.kind, i.time])).toEqual([
      ['sample', 2],
      ['context', 3],
      ['sample', 4],
    ]);
  });
});

describe('slotWidth', () => {
  it('keeps a frame wide enough for its label as it is, and widens a narrower one', () => {
    expect(slotWidth(135)).toBe(135);
    expect(slotWidth(60 * (9 / 16))).toBe(LABEL_SLOT);
  });
});

describe('audio that outlasts the video', () => {
  // 3 s of 30 fps video in a 4.5 s clip: the last video frame starts at 89/30 s and is held.
  const period = 1 / 30;
  const duration = 4.5;
  const videoEnd = 89 / 30;
  const s = resolveSamples(
    uniformStrategy.sample({ duration, budget: 4 }, uniformStrategy.defaultConfig),
    [],
  );
  const contextOf = (time: number, event: EventInterval | null = null, n = 16) => {
    const span = resolveSpan(s, duration, event, { kind: event ? 'event' : 'moment', time });
    const times = spanContext(span, event, n, period, videoEnd).map((c) => c.time);
    const items = betweenItems(
      span,
      s,
      times.map((time) => ({ time })),
      event,
      period,
      videoEnd,
    );
    return { span, times, items };
  };

  it('takes the end frame as the last video frame only well before the clip ends', () => {
    expect(lastVideoFrame(2.974, 4.508, period)).toBe(2.974);
    // A frame a period before the end is the clip's own last frame.
    expect(lastVideoFrame(4.508 - period, 4.508, period)).toBeNull();
    // A requested time echoed back, no frame, or no frame period: no evidence.
    expect(lastVideoFrame(4.508, 4.508, period)).toBeNull();
    expect(lastVideoFrame(null, 4.508, period)).toBeNull();
    expect(lastVideoFrame(2.974, 4.508, null)).toBeNull();
  });

  it('decodes no context past the last video frame in the gap that crosses it', () => {
    const { span, times, items } = contextOf(3.3);
    // Samples at 2.8125 s and 3.9375 s; the second shows the held last frame.
    expect(span.from?.time).toBe(2.8125);
    expect(span.to?.time).toBe(3.9375);
    expect(times.length).toBeGreaterThan(0);
    for (const t of times) expect(t).toBeLessThan(videoEnd);
    expect(items.filter((i) => i.kind === 'context')).toHaveLength(times.length);
    // A context frame asked for past the video's end is left out: it would repeat the last frame.
    expect(
      betweenItems(span, s, [{ time: 3.5 }, { time: videoEnd }], null, period, videoEnd).filter(
        (i) => i.kind === 'context',
      ),
    ).toEqual([]);
  });

  it('decodes no context after a sample that already shows the held frame', () => {
    const { span, times } = contextOf(4.2);
    expect(span.from?.time).toBe(3.9375);
    expect(span.to).toBeNull();
    expect(times).toEqual([]);
    expect(betweenItems(span, s, [{ time: 4.2 }], null, period, videoEnd)).toHaveLength(1);
  });

  it('shows the last video frame as context when no sample shows it', () => {
    // The last sample moved onto the frame before the last one; nothing after it is sampled.
    const moved = resolveSamples(
      uniformStrategy.sample({ duration, budget: 4 }, uniformStrategy.defaultConfig),
      [{ baseIndex: 3, time: 88 / 30 }],
    );
    const span = resolveSpan(moved, duration, null, { kind: 'moment', time: 4 });
    expect(span.from?.time).toBeCloseTo(88 / 30, 6);
    expect(span.to).toBeNull();
    const times = spanContext(span, null, 16, period, videoEnd).map((c) => c.time);
    expect(times).toHaveLength(1);
    expect(times[0]).toBeGreaterThanOrEqual(videoEnd);
    expect(times[0]).toBeLessThan(videoEnd + period);
    const items = betweenItems(span, moved, [{ time: times[0]! }], null, period, videoEnd);
    expect(items.filter((i) => i.kind === 'context')).toHaveLength(1);
  });

  it('looks before an event that runs on past the end of the video and a sample inside it', () => {
    // Uniform #4 (3.9375 s) is inside the event and shows the held frame; nothing comes after it.
    for (const start of [2.9, 2.95, 3, 3.5]) {
      const event = { start, end: 4.5 };
      for (const n of [1, 2, 3, 5]) {
        const { span, times, items } = contextOf(start, event, n);
        expect(span.reason).toBe('event');
        expect(span.to).toBeNull();
        const ctx = items.filter((i) => i.kind === 'context');
        // Every timestamp asked for is kept, and the footage before the held frame is looked at.
        expect(ctx).toHaveLength(times.length);
        expect(ctx.length).toBeGreaterThanOrEqual(Math.min(n, 2));
        for (const c of ctx) expect(c.time).toBeLessThan(videoEnd);
      }
    }
  });

  it('keeps a near-end sample from being repeated as context without end evidence', () => {
    // No end evidence: the last frame's start is only estimated from one frame rate, and on
    // mixed-rate footage the real last frame can start earlier, so a sample after the estimate
    // and a context timestamp just before it can show the same frame.
    const clip = 3;
    const moved = resolveSamples(
      uniformStrategy.sample({ duration: clip, budget: 4 }, uniformStrategy.defaultConfig),
      [
        { baseIndex: 2, time: 2.98 },
        { baseIndex: 3, time: clip },
      ],
    );
    const event = { start: 2.9, end: 2.99 };
    const span = resolveSpan(moved, clip, event, { kind: 'event', time: event.start });
    expect(span.inner.map((x) => x.time)).toEqual([2.98]);
    expect(span.to?.time).toBe(clip);
    const items = betweenItems(span, moved, [{ time: 2.95 }], event, period, null);
    expect(items.filter((i) => i.kind === 'context')).toEqual([]);
  });

  it('keeps the frame before a sample on the last video frame as context', () => {
    // The last sample moved onto the start of the last video frame, inside a short event: the
    // frame before it is a different one, though less than a period away.
    const late = videoEnd;
    const moved = resolveSamples(
      uniformStrategy.sample({ duration, budget: 4 }, uniformStrategy.defaultConfig),
      [{ baseIndex: 3, time: late }],
    );
    const event = { start: 2.96, end: 3.05 };
    const span = resolveSpan(moved, duration, event, { kind: 'event', time: event.start });
    expect(span.inner.map((x) => x.time)).toEqual([moved[3]!.time]);
    for (const n of [1, 2, 3, 5]) {
      const times = spanContext(span, event, n, period, videoEnd).map((c) => c.time);
      const items = betweenItems(
        span,
        moved,
        times.map((time) => ({ time })),
        event,
        period,
        videoEnd,
      );
      const ctx = items.filter((i) => i.kind === 'context');
      expect(ctx).toHaveLength(times.length);
      expect(ctx.length).toBeGreaterThan(0);
      for (const c of ctx) expect(c.time).toBeLessThan(videoEnd);
    }
  });

  it('keeps an event across the end of the video on the frames that exist', () => {
    const event = { start: 2.9, end: 3.6 };
    const { items } = contextOf(3.2, event, 8);
    const ctx = items.filter((i) => i.kind === 'context');
    expect(ctx.length).toBeGreaterThan(0);
    for (const c of ctx) expect(c.time).toBeLessThan(videoEnd);
    // Every sample in the stretch stays a sample.
    expect(items.filter((i) => i.kind === 'sample').map((i) => i.time)).toEqual([2.8125, 3.9375]);
  });

  it('without evidence of where the video ends, context can still fall past it', () => {
    const span = resolveSpan(s, duration, null, { kind: 'moment', time: 3.3 });
    const times = spanContext(span, null, 16, period).map((c) => c.time);
    expect(times.some((t) => t > videoEnd + period)).toBe(true);
  });
});
