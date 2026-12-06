import { roundTime } from './time';

/**
 * A manually annotated temporal interval, in seconds. Half-open, `[start, end)`: a timestamp
 * exactly at `end` is outside, as the frame shown from `end` on is the first one after the event.
 */
export interface EventInterval {
  start: number;
  end: number;
  label?: string;
}

export interface Segment {
  start: number;
  end: number;
  length: number;
}

export interface GapStats {
  /** Unsampled stretches: clip start → first sample, between samples, last sample → clip end. */
  segments: Segment[];
  /** Distances between consecutive samples only (length = samples - 1). */
  intervals: number[];
  largest: Segment | null;
  meanInterval: number | null;
  minInterval: number | null;
  maxInterval: number | null;
}

export function normalizeEvent(event: EventInterval, duration: number): EventInterval {
  const lo = Math.min(event.start, event.end);
  const hi = Math.max(event.start, event.end);
  const clampT = (t: number) => roundTime(Math.min(Math.max(t, 0), Math.max(duration, 0)));
  return { ...event, start: clampT(lo), end: clampT(hi) };
}

/** True when the interval contains any time at all. An event with `start === end` has none. */
export function hasDuration(event: EventInterval): boolean {
  return event.end !== event.start;
}

/** Whether `t` lies in the half-open interval `[start, end)`. Reversed bounds are accepted. */
export function isInsideEvent(t: number, event: EventInterval | null): boolean {
  if (!event) return false;
  const start = Math.min(event.start, event.end);
  const end = Math.max(event.start, event.end);
  return start <= t && t < end;
}

/** `times` must be sorted ascending. */
export function gapStats(times: readonly number[], duration: number): GapStats {
  const segments: Segment[] = [];
  const points = [0, ...times, duration];
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i]!;
    const end = points[i + 1]!;
    segments.push({ start, end, length: roundTime(end - start) });
  }
  const intervals: number[] = [];
  for (let i = 1; i < times.length; i++) intervals.push(roundTime(times[i]! - times[i - 1]!));
  let largest: Segment | null = null;
  for (const s of segments) if (!largest || s.length > largest.length) largest = s;
  const has = intervals.length > 0;
  return {
    segments,
    intervals,
    largest,
    meanInterval: has ? roundTime(intervals.reduce((a, b) => a + b, 0) / intervals.length) : null,
    minInterval: has ? Math.min(...intervals) : null,
    maxInterval: has ? Math.max(...intervals) : null,
  };
}

export interface EventCoverage {
  /** Indices of sampled timestamps with start <= t < end. */
  insideIndices: number[];
  insideCount: number;
  /** True when at least one sampled timestamp falls inside the interval. Says nothing about model perception. */
  hasTimestampInside: boolean;
  /** Index of the sample nearest to the interval, or null when there are no samples. */
  nearestIndex: number | null;
  /**
   * Distance from the nearest sample to the interval; 0 when a sample is inside, and also 0 for a
   * sample exactly at the excluded end (see `nearestAtEnd`).
   */
  nearestDistance: number | null;
  /** True when no sample is inside and the nearest one sits exactly on the excluded end. */
  nearestAtEnd: boolean;
  eventDuration: number;
}

/**
 * Temporal sampling coverage of one half-open interval `[start, end)`. Returns null for an event
 * with no duration: it can contain no timestamp, so no coverage is stated for it.
 */
export function eventCoverage(
  times: readonly number[],
  event: EventInterval,
): EventCoverage | null {
  if (!hasDuration(event)) return null;
  const start = Math.min(event.start, event.end);
  const end = Math.max(event.start, event.end);
  const insideIndices: number[] = [];
  let nearestIndex: number | null = null;
  let nearestDistance: number | null = null;
  times.forEach((t, i) => {
    const d = t < start ? start - t : t >= end ? t - end : 0;
    if (isInsideEvent(t, event)) insideIndices.push(i);
    if (nearestDistance === null || d < nearestDistance) {
      nearestDistance = d;
      nearestIndex = i;
    }
  });
  return {
    insideIndices,
    insideCount: insideIndices.length,
    hasTimestampInside: insideIndices.length > 0,
    nearestIndex,
    nearestDistance: nearestDistance === null ? null : roundTime(nearestDistance),
    nearestAtEnd:
      insideIndices.length === 0 && nearestIndex !== null && times[nearestIndex] === end,
    eventDuration: roundTime(end - start),
  };
}

/** The first lane whose timestamps miss the event, or null if none misses or no coverage is stated. */
export function firstMissingLane<K>(
  lanes: readonly { id: K; times: readonly number[] }[],
  event: EventInterval | null,
): K | null {
  if (!event) return null;
  const lane = lanes.find((l) => eventCoverage(l.times, event)?.hasTimestampInside === false);
  return lane ? lane.id : null;
}

/**
 * Upper bound on the fraction of the clip's duration represented by `sampleCount`
 * still frames, assuming each frame stands for one frame period. Sampled
 * timestamps are instants; this number makes that explicit.
 */
export function sampledDurationFraction(
  sampleCount: number,
  duration: number,
  framePeriod: number | null,
): number | null {
  if (!framePeriod || !(duration > 0) || sampleCount < 0) return null;
  return Math.min(1, (sampleCount * framePeriod) / duration);
}
