import { describe, expect, it } from 'vitest';
import {
  byStart,
  eventRows,
  eventsOverlap,
  neighbourAfterDelete,
  nextEventLabel,
  overlapsOf,
  type MarkedEvent,
} from './events';

const ev = (id: string, start: number, end: number, label = id): MarkedEvent => ({
  id,
  label,
  start,
  end,
});

describe('nextEventLabel', () => {
  it('numbers from 1 and fills the first free number', () => {
    expect(nextEventLabel([])).toBe('Event 1');
    expect(nextEventLabel([{ label: 'Event 1' }, { label: 'Red flash' }])).toBe('Event 2');
    expect(nextEventLabel([{ label: 'Event 2' }])).toBe('Event 1');
    expect(nextEventLabel([{ label: ' event 1 ' }])).toBe('Event 2');
  });
});

describe('overlap', () => {
  it('is half-open: touching events do not overlap, nested ones do', () => {
    expect(eventsOverlap(ev('a', 1, 2), ev('b', 2, 3))).toBe(false);
    expect(eventsOverlap(ev('a', 1, 2), ev('b', 1.5, 3))).toBe(true);
    expect(eventsOverlap(ev('a', 1, 4), ev('b', 2, 3))).toBe(true);
  });

  it('never applies to an event with no duration', () => {
    expect(eventsOverlap(ev('a', 1, 4), ev('b', 2, 2))).toBe(false);
  });

  it('lists the other overlapping events in time order', () => {
    const all = [ev('a', 5, 8), ev('b', 1, 6), ev('c', 6, 7), ev('d', 9, 10)];
    expect(overlapsOf(all, all[0]!).map((e) => e.id)).toEqual(['b', 'c']);
    expect(overlapsOf(all, all[3]!)).toEqual([]);
  });
});

describe('byStart', () => {
  it('sorts by start, then end, keeping creation order for equal intervals', () => {
    const all = [ev('a', 2, 3), ev('b', 1, 5), ev('c', 1, 2), ev('d', 1, 2)];
    expect(byStart(all).map((e) => e.id)).toEqual(['c', 'd', 'b', 'a']);
  });
});

describe('eventRows', () => {
  it('puts events that do not share time in one row', () => {
    const r = eventRows([ev('a', 0, 1), ev('b', 1, 2), ev('c', 3, 4)]);
    expect(r.rows).toBe(1);
    expect(r.row).toEqual({ a: 0, b: 0, c: 0 });
  });

  it('stacks overlapping events and reuses a row once it is free', () => {
    const r = eventRows([ev('a', 0, 4), ev('b', 1, 2), ev('c', 3, 5), ev('d', 4, 6)]);
    expect(r.row).toEqual({ a: 0, b: 1, c: 1, d: 0 });
    expect(r.rows).toBe(2);
  });

  it('gives an empty event inside another its own row', () => {
    const r = eventRows([ev('a', 0, 4), ev('b', 2, 2)]);
    expect(r.row.b).toBe(1);
  });

  it('keeps an empty event apart from an event that starts at the same time', () => {
    const r = eventRows([ev('a', 2, 4), ev('b', 2, 2)]);
    expect(r.row.a).not.toBe(r.row.b);
    const q = eventRows([ev('a', 0, 2), ev('b', 2, 2), ev('c', 2, 3)]);
    expect(new Set([q.row.a, q.row.b, q.row.c]).size).toBeGreaterThan(1);
    expect(q.row.b).not.toBe(q.row.c);
  });

  it('has one row when there is no event', () => {
    expect(eventRows([]).rows).toBe(1);
  });
});

describe('neighbourAfterDelete', () => {
  it('picks the next event in time, else the previous, else none', () => {
    const all = [ev('a', 0, 1), ev('b', 5, 6), ev('c', 2, 3)];
    expect(neighbourAfterDelete(all, 'c')).toBe('b');
    expect(neighbourAfterDelete(all, 'b')).toBe('c');
    expect(neighbourAfterDelete([ev('a', 0, 1)], 'a')).toBeNull();
  });
});
