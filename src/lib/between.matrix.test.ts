import { describe, expect, it } from 'vitest';
import { betweenItems, gapCount, gapMiddle, resolveSpan, spanContext } from './between';
import type { BetweenSpan, BetweenTarget } from './between';
import { hasDuration, isInsideEvent, type EventInterval } from './coverage';
import { randomStrategy, uniformStrategy } from './sampling';
import { resolveSamples, type Override, type Sample } from './sampling/overrides';
import { roundTime } from './time';

/**
 * Footage described by where its real frames start. A seek to t shows the frame that starts last
 * at or before t; past the last frame, that frame is held. What Between is told is only what the
 * app knows: the clip's duration, one estimated frame period and, when the browser showed it,
 * where the last video frame starts.
 */
interface Footage {
  name: string;
  duration: number;
  frames: number[];
  /** The browser's estimate; null where it has none. */
  framePeriod: number | null;
  videoEnd: number | null;
  /** The estimate is every frame's real period and the last frame's start is exact or measured. */
  exact: boolean;
}

const range = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => f(i));
const at30 = (n: number, from = 0) => range(n, (i) => from + i / 30);
const at8 = (n: number, from: number) => range(n, (i) => from + i / 8);

const FOOTAGE: Footage[] = [
  {
    name: '30 fps, 3 s',
    duration: 3,
    frames: at30(90),
    framePeriod: 1 / 30,
    videoEnd: null,
    exact: true,
  },
  {
    name: '30 fps, 3 s, frame rate not known',
    duration: 3,
    frames: at30(90),
    framePeriod: null,
    videoEnd: null,
    exact: false,
  },
  {
    name: '24 fps, 12 s',
    duration: 12,
    frames: range(288, (i) => i / 24),
    framePeriod: 1 / 24,
    videoEnd: null,
    exact: true,
  },
  {
    name: '30 then 8 fps, 4 s, estimate 30 fps',
    duration: 4,
    frames: [...at30(60), ...at8(16, 2)],
    framePeriod: 1 / 30,
    videoEnd: null,
    exact: false,
  },
  {
    name: '8 then 30 fps, 4 s, estimate 8 fps',
    duration: 4,
    frames: [...at8(16, 0), ...at30(60, 2)],
    framePeriod: 1 / 8,
    videoEnd: null,
    exact: false,
  },
  {
    name: '3 s of 30 fps video in 4.5 s of audio, end measured',
    duration: 4.5,
    frames: at30(90),
    framePeriod: 1 / 30,
    videoEnd: 89 / 30,
    exact: true,
  },
  {
    name: '3 s of 30 fps video in 4.5 s of audio, end not measured',
    duration: 4.5,
    frames: at30(90),
    framePeriod: 1 / 30,
    videoEnd: null,
    exact: false,
  },
  {
    name: '30 then 8 fps video, 3 s, in 4.5 s of audio, end measured',
    duration: 4.5,
    frames: [...at30(60), ...at8(8, 2)],
    framePeriod: 1 / 30,
    videoEnd: 2.875,
    exact: false,
  },
];

/** Index of the frame that is on screen at `t`. */
function frameAt(f: Footage, t: number): number {
  let lo = 0;
  let hi = f.frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (f.frames[mid]! <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * The frame a seek to `t` shows, or null within a couple of microseconds of a frame's start:
 * timestamps are kept to the microsecond, and which of the two frames a browser shows there is
 * not something the app can know.
 */
function frameOf(f: Footage, t: number): number | null {
  const k = frameAt(f, t - 2e-6);
  return frameAt(f, t + 2e-6) === k ? k : null;
}

/**
 * The frame a sample shows. A sample moved onto a measured frame start shows that frame, since
 * the measurement is the time the browser presented it at.
 */
const framesOf = (f: Footage, t: number) => [frameAt(f, t + 2e-6)];

/** How long frame `i` is on screen: the held last frame lasts to the clip's end. */
const frameLength = (f: Footage, i: number) => (f.frames[i + 1] ?? f.duration) - f.frames[i]!;

function sampleSets(f: Footage): { name: string; samples: Sample[] }[] {
  const D = f.duration;
  const p = f.framePeriod ?? 1 / 30;
  const last = f.frames.at(-1)!;
  const sets: { name: string; samples: Sample[] }[] = [];
  for (const budget of [1, 2, 3, 4, 5, 8, 13, 16, 32]) {
    sets.push({
      name: `uniform midpoint ${budget}`,
      samples: resolveSamples(
        uniformStrategy.sample({ duration: D, budget }, { endpoints: 'midpoint' }),
      ),
    });
    sets.push({
      name: `uniform inclusive ${budget}`,
      samples: resolveSamples(
        uniformStrategy.sample({ duration: D, budget }, { endpoints: 'inclusive' }),
      ),
    });
    sets.push({
      name: `random ${budget}`,
      samples: resolveSamples(randomStrategy.sample({ duration: D, budget }, { seed: '42' })),
    });
  }
  const base = uniformStrategy.sample({ duration: D, budget: 8 }, { endpoints: 'midpoint' });
  const s3 = base[3]!;
  const moved: [string, Override[]][] = [
    ['last moved to the clip end', [{ baseIndex: 7, time: D }]],
    ['first moved to 0', [{ baseIndex: 0, time: 0 }]],
    [
      'first to 0 and last to the end',
      [
        { baseIndex: 0, time: 0 },
        { baseIndex: 7, time: D },
      ],
    ],
    ['last moved onto the last frame', [{ baseIndex: 7, time: last }]],
    ['last moved late into the last frame', [{ baseIndex: 7, time: last + 0.9 * p }]],
    ['last moved just before the last frame', [{ baseIndex: 7, time: last - 0.1 * p }]],
    [
      'two at the end, 2.4 periods apart',
      [
        { baseIndex: 6, time: D - 2.4 * p },
        { baseIndex: 7, time: D },
      ],
    ],
    [
      'two at the end, 1.4 periods apart',
      [
        { baseIndex: 6, time: D - 1.4 * p },
        { baseIndex: 7, time: D },
      ],
    ],
    ['#5 half a period after #4', [{ baseIndex: 4, time: s3 + 0.5 * p }]],
    ['#5 1.4 periods after #4', [{ baseIndex: 4, time: s3 + 1.4 * p }]],
    ['#5 2 periods after #4', [{ baseIndex: 4, time: s3 + 2 * p }]],
    ['#5 2.4 periods after #4', [{ baseIndex: 4, time: s3 + 2.4 * p }]],
    ['#5 onto #4', [{ baseIndex: 4, time: s3 }]],
    ['#2 just over a period into the clip', [{ baseIndex: 0, time: 1.2 * p }]],
  ];
  for (const [name, overrides] of moved)
    sets.push({ name, samples: resolveSamples(base, overrides) });
  return sets;
}

function events(f: Footage, samples: readonly Sample[]): (EventInterval | null)[] {
  const D = f.duration;
  const p = f.framePeriod ?? 1 / 30;
  const last = f.frames.at(-1)!;
  const mid = samples[Math.floor(samples.length / 2)]?.time ?? D / 2;
  const list: EventInterval[] = [
    { start: 0.2 * D, end: 0.3 * D },
    { start: 0.45 * D, end: 0.45 * D + 0.5 * p },
    { start: 0.45 * D, end: 0.45 * D + 1.5 * p },
    { start: 0.1 * D, end: 0.9 * D },
    { start: 0, end: 0.1 * D },
    { start: 0.9 * D, end: D },
    { start: last - 0.5 * p, end: D },
    { start: last - 3 * p, end: last + 3 * p },
    { start: mid, end: mid + 0.3 },
    { start: mid - 0.3, end: mid },
    { start: mid - 0.5 * p, end: mid + 0.5 * p },
    { start: 1, end: 1 },
  ];
  if (last + 0.2 < D) list.push({ start: last + 0.2, end: D });
  // Event times are kept to the microsecond, as the app keeps them.
  return [null, ...list.map((e) => ({ start: roundTime(e.start), end: roundTime(e.end) }))];
}

interface Case {
  f: Footage;
  set: string;
  samples: Sample[];
  event: EventInterval | null;
  target: BetweenTarget;
  count: number;
  span: BetweenSpan;
  times: number[];
  context: number[];
}

function* cases(): Generator<Case> {
  for (const f of FOOTAGE)
    for (const { name, samples } of sampleSets(f))
      for (const event of events(f, samples)) {
        const targets: BetweenTarget[] = [];
        for (let k = 0; k < gapCount(samples); k++)
          targets.push({ kind: 'moment', time: gapMiddle(samples, f.duration, k) });
        if (event) targets.push({ kind: 'event', time: (event.start + event.end) / 2 });
        for (const target of targets)
          for (const count of [1, 2, 3, 5, 12, 16]) {
            const span = resolveSpan(samples, f.duration, event, target);
            const times = spanContext(span, event, count, f.framePeriod, f.videoEnd).map(
              (c) => c.time,
            );
            const items = betweenItems(
              span,
              samples,
              times.map((time) => ({ time })),
              event,
              f.framePeriod,
              f.videoEnd,
            );
            yield {
              f,
              set: name,
              samples,
              event,
              target,
              count,
              span,
              times,
              context: items.filter((i) => i.kind === 'context').map((i) => i.time),
            };
          }
      }
}

const ALL = [...cases()];
const describeCase = (c: Case, why: string) =>
  `${c.f.name} | ${c.set} | event ${c.event ? `${c.event.start.toFixed(4)}–${c.event.end.toFixed(4)}` : 'none'} | ${c.span.reason} ${c.span.start.toFixed(4)}–${c.span.end.toFixed(4)} | ${c.count} asked | context ${c.context.map((t) => t.toFixed(4)).join(',')} | ${why}`;

function violations(check: (c: Case) => string | null, only = (_: Case) => true): string[] {
  const out: string[] = [];
  for (const c of ALL) {
    if (!only(c)) continue;
    const why = check(c);
    if (why) out.push(describeCase(c, why));
  }
  return out;
}

const exact = (c: Case) => c.f.exact;
const ownSamples = (c: Case) =>
  c.samples.filter((s) => s.time >= c.span.start && s.time <= c.span.end);

describe('context-frame selection across the regression matrix', () => {
  it('covers every combination', () => {
    expect(ALL.length).toBeGreaterThan(50_000);
  });

  it('keeps every strategy sample in the stretch a sample, and never makes one context', () => {
    expect(
      violations((c) => {
        const items = betweenItems(
          c.span,
          c.samples,
          c.times.map((time) => ({ time })),
          c.event,
          c.f.framePeriod,
          c.f.videoEnd,
        );
        const shown = items.filter((i) => i.kind === 'sample').map((i) => i.time);
        const want = ownSamples(c).map((s) => s.time);
        if (shown.join() !== want.join()) return `samples shown ${shown.join()} of ${want.join()}`;
        const onSample = c.context.find((t) => c.samples.some((s) => s.time === t));
        return onSample === undefined ? null : `context at sample time ${onSample}`;
      }),
    ).toEqual([]);
  });

  it('places context only inside the stretch, in order, once each', () => {
    expect(
      violations((c) => {
        if (c.context.some((t) => !Number.isFinite(t) || t < c.span.start || t > c.span.end))
          return 'outside the stretch';
        if (c.context.some((t, k) => k > 0 && !(t > c.context[k - 1]!))) return 'not increasing';
        return c.context.length > c.count ? 'more than asked' : null;
      }),
    ).toEqual([]);
  });

  it('marks the event with its half-open interval', () => {
    expect(
      violations((c) => {
        if (c.span.reason !== 'event' || !c.event) return null;
        const { start, end } = c.event;
        if (c.span.inner.some((s) => !isInsideEvent(s.time, c.event))) return 'inner not inside';
        if (c.span.from && c.span.from.time >= start) return 'from not before the event';
        if (c.span.to && c.span.to.time < end) return 'to before the event ends';
        return hasDuration(c.event) ? null : 'event without a duration';
      }),
    ).toEqual([]);
  });

  it('keeps every timestamp it asks for: none is chosen only to be left out', () => {
    expect(
      violations((c) =>
        c.context.length === c.times.length
          ? null
          : `asked ${c.times.map((t) => t.toFixed(4)).join(',')}`,
      ),
    ).toEqual([]);
  });

  it('shows no frame twice where frame timing is known', () => {
    expect(
      violations((c) => {
        const seen = new Set(ownSamples(c).flatMap((s) => framesOf(c.f, s.time)));
        for (const t of c.context) {
          const k = frameOf(c.f, t);
          if (k === null) continue;
          if (seen.has(k)) return `frame ${k} again at ${t.toFixed(4)}`;
          seen.add(k);
        }
        return null;
      }, exact),
    ).toEqual([]);
  });

  it('decodes nothing past the end of the video when the end was measured', () => {
    expect(
      violations(
        (c) => {
          const end = c.f.videoEnd!;
          const held = c.context.filter((t) => t >= end - 1e-6);
          if (held.some((t) => t >= end + c.f.framePeriod!)) return 'past the last frame';
          return held.length > 1 ? 'last frame more than once' : null;
        },
        (c) => c.f.videoEnd !== null,
      ),
    ).toEqual([]);
  });

  it('looks into a stretch when it holds a frame no sample shows, a period clear of them', () => {
    expect(
      violations((c) => {
        if (c.context.length > 0) return null;
        const own = ownSamples(c);
        const shown = new Set(own.flatMap((s) => framesOf(c.f, s.time)));
        const p = c.f.framePeriod!;
        const step = p / 16;
        for (let t = c.span.start; t <= c.span.end; t += step) {
          if (t >= c.f.duration) break;
          if (own.some((s) => Math.abs(s.time - t) < p)) continue;
          if (!c.span.from && t < 0) continue;
          const k = frameOf(c.f, t);
          if (k !== null && !shown.has(k)) return `frame ${k} at ${t.toFixed(4)} unseen`;
        }
        return null;
      }, exact),
    ).toEqual([]);
  });

  it('looks into an event when it holds a frame no sample shows, a period clear of them', () => {
    expect(
      violations((c) => {
        const ev = c.event;
        if (!ev || c.span.reason !== 'event' || ev.end <= ev.start) return null;
        if (c.context.some((t) => t >= ev.start && t < ev.end)) return null;
        const own = ownSamples(c);
        const shown = new Set(own.flatMap((s) => framesOf(c.f, s.time)));
        const p = c.f.framePeriod!;
        for (let t = Math.max(ev.start, c.span.start); t < ev.end && t <= c.span.end; t += p / 16) {
          // Past a measured video end the event holds only the held last frame, which the
          // stretch before it may show; inside, there is nothing new to look at.
          if (t >= (c.f.videoEnd ?? c.f.duration)) break;
          if (own.some((s) => Math.abs(s.time - t) < p)) continue;
          const k = frameOf(c.f, t);
          if (k !== null && !shown.has(k))
            return `frame ${k} at ${t.toFixed(4)} in the event unseen`;
        }
        return null;
      }, exact),
    ).toEqual([]);
  });

  it('repeats a frame only where the estimate or the missing end allows it', () => {
    // Where a real frame lasts longer than the estimated period, or past an unmeasured video end,
    // two timestamps a period apart can show one frame. That is the documented limitation; a
    // repeat anywhere else is a bug.
    expect(
      violations(
        (c) => {
          const owners = new Map(
            ownSamples(c).flatMap((s) => framesOf(c.f, s.time).map((k) => [k, s.time] as const)),
          );
          for (const t of c.context) {
            const k = frameOf(c.f, t);
            if (k === null) continue;
            if (owners.has(k) && frameLength(c.f, k) <= c.f.framePeriod! * 1.01)
              return `frame ${k} (${frameLength(c.f, k).toFixed(4)} s) again at ${t.toFixed(4)}`;
            owners.set(k, t);
          }
          return null;
        },
        (c) => !c.f.exact && c.f.framePeriod !== null,
      ),
    ).toEqual([]);
  });

  it('asks for no more context than the budget', () => {
    expect(
      violations((c) => (c.times.length <= c.count ? null : `${c.times.length} asked`)),
    ).toEqual([]);
  });

  it('without a frame rate, keeps context off the samples and uses the whole budget', () => {
    // Nothing can be said about frame identity, so the budget is spread over the stretch, never
    // on a sample's own time, and two context frames may show one frame.
    expect(
      violations(
        (c) => {
          const own = ownSamples(c).map((s) => s.time);
          if (c.context.some((t) => own.includes(t))) return 'context on a sample';
          const room =
            c.span.end > c.span.start && !(c.span.from && c.span.from.time >= c.f.duration);
          return room && c.context.length !== c.count ? `${c.context.length} of ${c.count}` : null;
        },
        (c) => c.f.framePeriod === null,
      ),
    ).toEqual([]);
  });
});
