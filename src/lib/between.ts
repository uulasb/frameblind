import { hasDuration, isInsideEvent, type EventInterval } from './coverage';
import type { Sample } from './sampling/overrides';
import { roundTime } from './time';

/** Timestamps are kept to the microsecond: closer than this is the same time. */
const TIME_EPSILON = 1e-6;

/**
 * The stretch being looked into, always bounded by samples of one strategy (or the clip's ends).
 * A gap has no sample strictly inside it. Around an event, the stretch runs from the last sample
 * before the event to the first at or after its end, so samples inside the event lie within it.
 */
export interface BetweenSpan {
  /** The sample the stretch starts at, or null when it starts at the beginning of the clip. */
  from: Sample | null;
  /** The sample the stretch ends at, or null when it runs to the end of the clip. */
  to: Sample | null;
  start: number;
  end: number;
  /** Around the marked event, or one gap between consecutive samples. */
  reason: 'event' | 'gap';
  /** Samples strictly between `from` and `to`, in time order. Always empty for a gap. */
  inner: Sample[];
  /** Index of the first gap the stretch covers; it covers `inner.length + 1` gaps. */
  gap: number;
  /** The clip's duration. */
  duration: number;
}

export type BetweenItem =
  | { kind: 'sample'; time: number; sample: Sample; inside: boolean }
  /** A frame decoded only to be looked at. No strategy chose it. */
  | { kind: 'context'; time: number; inside: boolean };

/**
 * What to look into, anchored to a moment rather than to a gap's number, so a change of budget,
 * strategy or a moved sample keeps the same place in the clip: the gap that contains `time`, or
 * the marked event. `time` of an event target is where it falls back to when the event goes.
 */
export type BetweenTarget = { kind: 'event'; time: number } | { kind: 'moment'; time: number };

const byTime = (samples: readonly Sample[]) => [...samples].sort((a, b) => a.time - b.time);

/** The number of gaps a strategy's samples leave, counting both ends of the clip. */
export const gapCount = (samples: readonly Sample[]) => samples.length + 1;

/** The gap that contains `time`: a sample exactly at `time` starts the gap. */
export function gapIndexAt(samples: readonly Sample[], time: number): number {
  return samples.filter((s) => s.time <= time).length;
}

function gapSpan(sorted: readonly Sample[], duration: number, index: number): BetweenSpan {
  const k = Math.max(0, Math.min(sorted.length, index));
  const from = sorted[k - 1] ?? null;
  const to = sorted[k] ?? null;
  return {
    from,
    to,
    start: from?.time ?? 0,
    end: to?.time ?? duration,
    reason: 'gap',
    inner: [],
    gap: k,
    duration,
  };
}

/** The middle of gap `index`, the moment a step to that gap anchors to. */
export function gapMiddle(samples: readonly Sample[], duration: number, index: number): number {
  const g = gapSpan(byTime(samples), duration, index);
  return (g.start + g.end) / 2;
}

/**
 * The stretch a target refers to: around the event while it has a duration, else the gap that
 * contains the target's moment.
 */
export function resolveSpan(
  samples: readonly Sample[],
  duration: number,
  event: EventInterval | null,
  target: BetweenTarget,
): BetweenSpan {
  const sorted = byTime(samples);
  if (target.kind === 'event' && event && hasDuration(event)) {
    const start = Math.min(event.start, event.end);
    const end = Math.max(event.start, event.end);
    const before = sorted.filter((s) => s.time < start);
    const from = before.at(-1) ?? null;
    const to = sorted.find((s) => s.time >= end) ?? null;
    const inner = sorted.filter((s) => s.time >= start && s.time < end);
    return {
      from,
      to,
      start: from?.time ?? 0,
      end: to?.time ?? duration,
      reason: 'event',
      inner,
      gap: before.length,
      duration,
    };
  }
  return gapSpan(sorted, duration, gapIndexAt(sorted, target.time));
}

/**
 * The target one gap before or after a stretch: the nearest gap outside it that has a length, by
 * its middle. A gap between two samples at the same time, or before a sample at 0 s, holds no
 * moment to anchor to and is passed over. Null when there is no such gap.
 */
export function stepTarget(
  samples: readonly Sample[],
  duration: number,
  span: BetweenSpan,
  direction: -1 | 1,
): BetweenTarget | null {
  const sorted = byTime(samples);
  const first = direction < 0 ? span.gap - 1 : span.gap + span.inner.length + 1;
  for (let k = first; k >= 0 && k <= sorted.length; k += direction) {
    const g = gapSpan(sorted, duration, k);
    if (g.end > g.start) return { kind: 'moment', time: (g.start + g.end) / 2 };
  }
  return null;
}

/**
 * Where the view opens: the event when it has a duration, else the gap after the selected
 * sample, else the longest gap. Opening reads the selection and never changes it.
 */
export function openingTarget(
  samples: readonly Sample[],
  duration: number,
  event: EventInterval | null,
  selected: Sample | null,
): BetweenTarget {
  if (event && hasDuration(event)) return { kind: 'event', time: (event.start + event.end) / 2 };
  const sorted = byTime(samples);
  if (selected) {
    const at = sorted.findIndex((s) => s.baseIndex === selected.baseIndex);
    if (at >= 0) return { kind: 'moment', time: gapMiddle(sorted, duration, at + 1) };
  }
  let best = 0;
  let longest = -1;
  for (let k = 0; k <= sorted.length; k++) {
    const length = (sorted[k]?.time ?? duration) - (sorted[k - 1]?.time ?? 0);
    if (length > longest) [best, longest] = [k, length];
  }
  return { kind: 'moment', time: gapMiddle(sorted, duration, best) };
}

/** The stretch the view opens on, or null with neither an event nor a selected sample. */
export function betweenSpan(
  samples: readonly Sample[],
  duration: number,
  event: EventInterval | null,
  selected: Sample | null,
): BetweenSpan | null {
  if (!(event && hasDuration(event)) && !selected) return null;
  return resolveSpan(samples, duration, event, openingTarget(samples, duration, event, selected));
}

/**
 * Where the video's last frame starts, from the frame a seek to the clip's end presented. Only a
 * frame more than a period and a half before the end counts: then an audio track outlasts the
 * video, and that frame is held to the end. Null without that evidence.
 */
export function lastVideoFrame(
  presented: number | null,
  duration: number,
  framePeriod: number | null,
): number | null {
  if (presented === null || !framePeriod || framePeriod <= 0) return null;
  return presented >= 0 && presented < duration - 1.5 * framePeriod ? presented : null;
}

/**
 * Where the last frame starts when the stretch reaches it: past `videoEnd` (the last video
 * frame, when known) every seek shows that frame; otherwise a sample at the clip's end shows the
 * frame that runs to the end and starts about a period earlier. Null otherwise.
 */
function lastFrameStart(
  span: BetweenSpan,
  framePeriod: number | null,
  videoEnd: number | null,
): number | null {
  if (!framePeriod || framePeriod <= 0) return null;
  if (videoEnd !== null && span.end > videoEnd + framePeriod - TIME_EPSILON) return videoEnd;
  return span.to && span.to.time >= span.duration - TIME_EPSILON
    ? span.duration - framePeriod
    : null;
}

/**
 * Where context frames can go in a stretch: at least a period from every sample (off a sample's
 * own time, without a period), short of a last frame a sample already shows and of the end of
 * one no sample shows. spanContext places timestamps only here and betweenItems keeps only those
 * here, so no timestamp is chosen only to be left out. A timestamp may not sit on a closed edge.
 */
interface Room {
  start: number;
  end: number;
  openStart: boolean;
  openEnd: boolean;
}

function contextRoom(
  span: BetweenSpan,
  framePeriod: number | null,
  videoEnd: number | null,
): Room[] {
  const period = framePeriod && framePeriod > 0 ? framePeriod : 0;
  const lastFrame = lastFrameStart(span, framePeriod, videoEnd);
  const samples = [span.from, ...span.inner, span.to].filter((s): s is Sample => s !== null);
  // A sample on the last frame shows it, and the edge below keeps context off that frame. Only a
  // measured last frame is known to hold every sample from its start; an estimated one can start
  // earlier than estimated, so there only the final sample is taken to show it.
  const onLast = (s: Sample) =>
    lastFrame !== null &&
    (s === span.to || (lastFrame === videoEnd && s.time >= lastFrame - TIME_EPSILON));
  const shown = lastFrame !== null && samples.some((s) => s.time >= lastFrame - TIME_EPSILON);
  // Timestamps are kept to the microsecond, so the edge keeps a few of them clear.
  const edge = Math.min(
    span.duration,
    lastFrame === null ? Infinity : lastFrame + (shown ? 0 : period),
  );
  const hi = Math.min(span.end, edge - 4 * TIME_EPSILON);
  const room: Room[] =
    hi >= span.start ? [{ start: span.start, end: hi, openStart: true, openEnd: true }] : [];
  return clear(
    room,
    samples.filter((s) => !onLast(s)).map((s) => s.time),
    period,
  );
}

/**
 * The room left once what is within a period of each time is taken out; without a period, only
 * the time itself. A period away shows another frame, so that time stays in, even where it is the
 * only one left between two times two periods apart.
 */
function clear(room: readonly Room[], times: readonly number[], period: number): Room[] {
  let out = [...room];
  for (const t of times) {
    const a = t - period;
    const b = t + period;
    out = out.flatMap((r) => {
      if (b < r.start || a > r.end) return [r];
      const kept: Room[] = [];
      if (period > 0 ? a >= r.start - TIME_EPSILON : a > r.start)
        kept.push({ ...r, end: Math.min(r.end, a), openEnd: period > 0 });
      if (period > 0 ? b <= r.end + TIME_EPSILON : b < r.end)
        kept.push({ ...r, start: Math.max(r.start, b), openStart: period > 0 });
      return kept;
    });
  }
  return out;
}

/** The room between `lo` and `hi`, both of which may be used. */
function within(room: readonly Room[], lo: number, hi: number): Room[] {
  return room.flatMap((r) => {
    const start = Math.max(r.start, lo);
    const end = Math.min(r.end, hi);
    if (end < start - TIME_EPSILON) return [];
    return [
      {
        start,
        end,
        openStart: start > r.start || r.openStart,
        openEnd: end < r.end || r.openEnd,
      },
    ];
  });
}

const inRoom = (t: number, room: readonly Room[]) =>
  room.some(
    (r) =>
      (r.openStart ? t >= r.start - TIME_EPSILON : t > r.start) &&
      (r.openEnd ? t <= r.end + TIME_EPSILON : t < r.end),
  );

/** How many timestamps a piece holds, at least a period apart and half a period from a closed edge. */
function capacity(piece: Room, period: number): number {
  if (!period) return piece.end > piece.start ? Number.POSITIVE_INFINITY : 0;
  const room =
    piece.end - piece.start - (piece.openStart ? 0 : period / 2) - (piece.openEnd ? 0 : period / 2);
  return room < -TIME_EPSILON ? 0 : Math.floor(room / period + TIME_EPSILON) + 1;
}

const roomFor = (room: readonly Room[], period: number) =>
  room.reduce((t, r) => t + capacity(r, period), 0);

/** `n` timestamps a period apart or more, centred in the piece. */
function place(piece: Room, n: number, period: number): { time: number }[] {
  const a = piece.start - (piece.openStart ? period / 2 : 0);
  const b = piece.end + (piece.openEnd ? period / 2 : 0);
  return Array.from({ length: n }, (_, j) => ({ time: roundTime(a + ((j + 0.5) * (b - a)) / n) }));
}

/** Shares `n` between pieces by length, none beyond what it holds. */
function allot(pieces: readonly Room[], n: number, period: number): number[] {
  const caps = pieces.map((p) => capacity(p, period));
  const counts = pieces.map(() => 0);
  let left = Math.min(
    n,
    caps.reduce((a, b) => a + b, 0),
  );
  while (left > 0) {
    const open = pieces.map((_, k) => k).filter((k) => counts[k]! < caps[k]!);
    const total = open.reduce((t, k) => t + (pieces[k]!.end - pieces[k]!.start), 0);
    const share = open.map((k) =>
      total > 0 ? (left * (pieces[k]!.end - pieces[k]!.start)) / total : left / open.length,
    );
    let given = 0;
    open.forEach((k, j) => {
      const add = Math.min(Math.floor(share[j]!), caps[k]! - counts[k]!);
      counts[k]! += add;
      given += add;
    });
    // What is left goes to the pieces with the largest remainders, one each.
    for (const j of open.map((_, j) => j).sort((x, y) => (share[y]! % 1) - (share[x]! % 1))) {
      if (given >= left) break;
      const k = open[j]!;
      if (counts[k]! < caps[k]!) {
        counts[k]!++;
        given++;
      }
    }
    left -= given;
    if (given === 0) break;
  }
  return counts;
}

/** Up to `n` timestamps in the room, shared between its pieces by length. */
function spread(room: readonly Room[], n: number, period: number): { time: number }[] {
  const counts = allot(room, n, period);
  return room.flatMap((r, k) => place(r, counts[k]!, period));
}

/**
 * Context timestamps for a stretch, all in its room (see contextRoom), shared by length so every
 * gap is looked into. Around an event, half of them (rounded up) go inside it, and the stretches
 * before and after it share the rest, kept a period from those inside; what one side has no room
 * for goes to the other, then inside. The period is the browser's estimate, so no frame number is
 * derived from it.
 */
export function spanContext(
  span: BetweenSpan,
  event: EventInterval | null,
  count: number,
  framePeriod: number | null,
  videoEnd: number | null = null,
): { time: number }[] {
  if (count < 1) return [];
  const period = framePeriod && framePeriod > 0 ? framePeriod : 0;
  const room = contextRoom(span, framePeriod, videoEnd);
  const sorted = (cs: { time: number }[]) => {
    const seen = new Set<number>();
    return cs.filter((c) => !seen.has(c.time) && seen.add(c.time)).sort((a, b) => a.time - b.time);
  };
  if (span.reason !== 'event' || !event || !hasDuration(event)) {
    return sorted(spread(room, count, period));
  }
  const evStart = Math.min(event.start, event.end);
  const evEnd = Math.max(event.start, event.end);
  // An event holds its start but not its end, and the stretch before it ends short of its start.
  const inRoomOfEvent = within(room, evStart, evEnd - 4 * TIME_EPSILON);
  const most = Math.min(count, roomFor(inRoomOfEvent, period));
  const inside = Math.ceil(count / 2);
  const after = count - inside - Math.floor((count - inside) / 2);
  for (let n = Math.min(inside, most); ; n++) {
    const ins = spread(inRoomOfEvent, n, period);
    const rest = clear(
      room,
      ins.map((c) => c.time),
      period,
    );
    const pre = within(rest, Number.NEGATIVE_INFINITY, evStart - 4 * TIME_EPSILON);
    const post = within(rest, evEnd, Number.POSITIVE_INFINITY);
    const preRoom = roomFor(pre, period);
    const postRoom = roomFor(post, period);
    if (n < most && preRoom + postRoom < count - n) continue;
    let a = Math.min(postRoom, after);
    const b = Math.min(preRoom, count - n - a);
    a = Math.min(postRoom, count - n - b);
    return sorted([...spread(pre, b, period), ...ins, ...spread(post, a, period)]);
  }
}

/**
 * The samples and context frames of a stretch, in time order. Every sample in the stretch stays a
 * sample. A context timestamp less than a frame period from a sample could show that sample's
 * frame, so it is left out; without a frame period only an identical timestamp is.
 */
export function betweenItems(
  span: BetweenSpan,
  samples: readonly Sample[],
  context: readonly { time: number }[],
  event: EventInterval | null,
  framePeriod: number | null = null,
  videoEnd: number | null = null,
): BetweenItem[] {
  const own = samples
    .filter((s) => s.time >= span.start && s.time <= span.end)
    .map((s): BetweenItem => ({
      kind: 'sample',
      time: s.time,
      sample: s,
      inside: isInsideEvent(s.time, event),
    }));
  const room = contextRoom(span, framePeriod, videoEnd);
  const ctx = context
    .filter((c) => inRoom(c.time, room))
    .map((c): BetweenItem => ({ kind: 'context', ...c, inside: isInsideEvent(c.time, event) }));
  return [...own, ...ctx].sort((a, b) => a.time - b.time || (a.kind === 'sample' ? -1 : 1));
}

/** Narrowest slot that holds an item's label ("Sample #32") and time below its frame. */
export const LABEL_SLOT = 56;

/** Width of one item in the strip: its frame's width, widened when a label would not fit under it. */
export function slotWidth(frameWidth: number): number {
  return Math.max(frameWidth, LABEL_SLOT);
}
