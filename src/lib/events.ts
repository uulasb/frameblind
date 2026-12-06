import type { EventInterval } from './coverage';

/** A named interval the user marked. Events are independent: they may overlap or nest. */
export interface MarkedEvent extends EventInterval {
  id: string;
  label: string;
}

/** "Event N" with the smallest N no event is already called. */
export function nextEventLabel(events: readonly { label: string }[]): string {
  const taken = new Set(events.map((e) => e.label.trim().toLowerCase()));
  let n = 1;
  while (taken.has(`event ${n}`)) n++;
  return `Event ${n}`;
}

/** Events in time order: by start, then end, then the order they were made. */
export function byStart<T extends EventInterval>(events: readonly T[]): T[] {
  return [...events].sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * Whether two events share some time. Intervals are half-open, so events that only touch do not
 * overlap, and an event with no duration overlaps nothing.
 */
export function eventsOverlap(a: EventInterval, b: EventInterval): boolean {
  return Math.max(a.start, b.start) < Math.min(a.end, b.end);
}

/** The other events that share time with `event`, in time order. */
export function overlapsOf<T extends MarkedEvent>(events: readonly T[], event: MarkedEvent): T[] {
  return byStart(events).filter((e) => e.id !== event.id && eventsOverlap(e, event));
}

/**
 * Rows for drawing events on one lane: each goes in the first row whose last event ends at or
 * before its start, so events that share time never cover each other. An event with no duration
 * inside another still gets its own row, so it stays visible.
 */
export function eventRows(events: readonly MarkedEvent[]): {
  row: Record<string, number>;
  rows: number;
} {
  const ends: number[] = [];
  const points: boolean[] = [];
  const row: Record<string, number> = {};
  for (const e of byStart(events)) {
    const point = e.end <= e.start;
    let r = ends.findIndex((end, i) => end < e.start || (end === e.start && !point && !points[i]));
    if (r < 0) r = ends.push(0) - 1;
    ends[r] = Math.max(e.end, e.start);
    points[r] = point;
    row[e.id] = r;
  }
  return { row, rows: Math.max(1, ends.length) };
}

/** After deleting `id`, the event to make active: the next in time, else the previous. */
export function neighbourAfterDelete(events: readonly MarkedEvent[], id: string): string | null {
  const sorted = byStart(events);
  const at = sorted.findIndex((e) => e.id === id);
  if (at < 0) return null;
  return (sorted[at + 1] ?? sorted[at - 1])?.id ?? null;
}
