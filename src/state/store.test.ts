import { describe, expect, it } from 'vitest';
import {
  activeEventOf,
  hasUnsavedWork,
  initialState,
  openingState,
  reducer,
  type Action,
  type State,
} from './store';

const opened: State = openingState({ start: 7.3, end: 7.7, label: 'Red flash' }, 10);
const after = (...actions: Action[]) => actions.reduce(reducer, opened);

describe('hasUnsavedWork', () => {
  it('is false for a document as it opened, and for navigation alone', () => {
    expect(hasUnsavedWork(opened, opened)).toBe(false);
    const moved = after({ type: 'select', selection: { strategy: 'random', baseIndex: 3 } });
    expect(hasUnsavedWork(moved, opened)).toBe(false);
    const view = after({ type: 'active', strategy: 'random' }, { type: 'compare', compare: false });
    expect(hasUnsavedWork(view, opened)).toBe(false);
  });

  it.each<[string, Action]>([
    ['budget', { type: 'budget', budget: 12 }],
    ['seed', { type: 'seed', seed: '7' }],
    ['endpoint mode', { type: 'uniform', config: { endpoints: 'inclusive' } }],
    ['a moved sample', { type: 'replace', strategy: 'uniform', baseIndex: 2, time: 4 }],
    ['an edited event', { type: 'event', event: { start: 7, end: 7.7 } }],
    ['a cleared event', { type: 'event', event: null }],
    ['a second event', { type: 'event-add', event: { start: 1, end: 2 } }],
    ['a renamed event', { type: 'event-rename', id: 'event-1', label: 'Flash' }],
    ['patch geometry', { type: 'xray', patch: { patchSize: 14 } }],
  ])('is true after changing %s', (_name, action) => {
    expect(hasUnsavedWork(after(action), opened)).toBe(true);
  });

  it('is false again once a change is undone', () => {
    const back = after({ type: 'budget', budget: 12 }, { type: 'budget', budget: 8 });
    expect(hasUnsavedWork(back, opened)).toBe(false);
  });
});

describe('events', () => {
  const run = (...actions: Action[]) => actions.reduce(reducer, initialState);

  it('opens with the video’s event active and named', () => {
    expect(opened.events).toEqual([{ id: 'event-1', label: 'Red flash', start: 7.3, end: 7.7 }]);
    expect(activeEventOf(opened)?.id).toBe('event-1');
  });

  it('adds named events, each made active, with ids that are never reused', () => {
    const s = run(
      { type: 'event-add', event: { start: 1, end: 2 } },
      { type: 'event-add', event: { start: 3, end: 4 }, label: '  Door  ' },
    );
    expect(s.events.map((e) => e.label)).toEqual(['Event 1', 'Door']);
    const t = (
      [
        { type: 'event-delete', id: 'event-2' },
        { type: 'event-add', event: { start: 5, end: 6 } },
      ] as Action[]
    ).reduce(reducer, s);
    expect(t.events.map((e) => [e.id, e.label])).toEqual([
      ['event-1', 'Event 1'],
      ['event-3', 'Event 2'],
    ]);
    expect(t.activeEvent).toBe('event-3');
  });

  it('edits only the active event and keeps its name', () => {
    const s = run(
      { type: 'event-add', event: { start: 1, end: 2 } },
      { type: 'event-add', event: { start: 3, end: 4 } },
      { type: 'event-select', id: 'event-1' },
      { type: 'event', event: { start: 1.5, end: 2.5 } },
    );
    expect(s.events).toEqual([
      { id: 'event-1', label: 'Event 1', start: 1.5, end: 2.5 },
      { id: 'event-2', label: 'Event 2', start: 3, end: 4 },
    ]);
  });

  it('makes an event when none is active, and deletes the active one with null', () => {
    const s = run({ type: 'event', event: { start: 1, end: 2 } });
    expect(s.events).toHaveLength(1);
    expect(
      run({ type: 'event', event: { start: 1, end: 2 } }, { type: 'event', event: null }).events,
    ).toEqual([]);
  });

  it('activates the next event in time after deleting the active one', () => {
    const s = run(
      { type: 'event-add', event: { start: 5, end: 6 } },
      { type: 'event-add', event: { start: 1, end: 2 } },
      { type: 'event-add', event: { start: 3, end: 4 } },
      { type: 'event-delete', id: 'event-3' },
    );
    expect(s.activeEvent).toBe('event-1');
    expect(reducer(s, { type: 'event-delete', id: 'event-2' }).activeEvent).toBe('event-1');
  });

  it('ignores blank names, unknown ids and selecting the active event', () => {
    const s = run({ type: 'event-add', event: { start: 1, end: 2 } });
    expect(reducer(s, { type: 'event-rename', id: 'event-1', label: '   ' })).toBe(s);
    expect(reducer(s, { type: 'event-select', id: 'nope' })).toBe(s);
    expect(reducer(s, { type: 'event-select', id: 'event-1' })).toBe(s);
    expect(reducer(s, { type: 'event-delete', id: 'nope' })).toBe(s);
  });

  it('treats the active event as navigation, not work', () => {
    const two = reducer(opened, { type: 'event-add', event: { start: 1, end: 2 } });
    const back = reducer(two, { type: 'event-select', id: 'event-1' });
    expect(hasUnsavedWork(back, two)).toBe(false);
  });

  it('keeps overlapping events as they are', () => {
    const s = run(
      { type: 'event-add', event: { start: 1, end: 4 } },
      { type: 'event-add', event: { start: 2, end: 3 } },
    );
    expect(s.events.map((e) => [e.start, e.end])).toEqual([
      [1, 4],
      [2, 3],
    ]);
  });
});

describe('lanes', () => {
  const run = (...actions: Action[]) => actions.reduce(reducer, initialState);

  it('adds a lane in lane order and makes it active', () => {
    const s = run({ type: 'lane', strategy: 'rate', on: true });
    expect(s.lanes).toEqual(['uniform', 'random', 'rate']);
    expect(s.active).toBe('rate');
    expect(s.selection).toEqual({ strategy: 'rate', baseIndex: 0 });
  });

  it('removing the active lane hands activity and selection to the first left', () => {
    const s = run(
      { type: 'lane', strategy: 'rate', on: true },
      { type: 'lane', strategy: 'rate', on: false },
    );
    expect(s.lanes).toEqual(['uniform', 'random']);
    expect(s.active).toBe('uniform');
    expect(s.selection).toEqual({ strategy: 'uniform', baseIndex: 0 });
  });

  it('never removes the last lane', () => {
    const s = run(
      { type: 'lane', strategy: 'random', on: false },
      { type: 'lane', strategy: 'uniform', on: false },
    );
    expect(s.lanes).toEqual(['uniform']);
  });

  it('a new budget clears moved samples except on a custom list', () => {
    const s = run(
      { type: 'replace', strategy: 'custom', baseIndex: 0, time: 1 },
      { type: 'replace', strategy: 'rate', baseIndex: 0, time: 1 },
      { type: 'budget', budget: 12 },
    );
    expect(s.overrides.custom).toHaveLength(1);
    expect(s.overrides.rate).toHaveLength(0);
  });

  it('a new rate or list clears that lane’s moved samples and counts as work', () => {
    const moved = run({ type: 'replace', strategy: 'rate', baseIndex: 0, time: 1 });
    const s = reducer(moved, { type: 'rate', config: { fps: 2, overCap: 'spread' } });
    expect(s.overrides.rate).toEqual([]);
    expect(hasUnsavedWork(s, initialState)).toBe(true);
    const c = reducer(initialState, {
      type: 'custom',
      config: { raw: '1 2', unit: 's', source: null },
    });
    expect(hasUnsavedWork(c, initialState)).toBe(true);
    expect(hasUnsavedWork(run({ type: 'lane', strategy: 'rate', on: true }), initialState)).toBe(
      false,
    );
  });

  it('applying the same custom list again keeps its moved samples', () => {
    const config = { raw: '1 2', unit: 's' as const, source: null };
    const moved = run(
      { type: 'custom', config },
      { type: 'replace', strategy: 'custom', baseIndex: 0, time: 1.5 },
    );
    const s = reducer(moved, { type: 'custom', config: { ...config } });
    expect(s).toBe(moved);
    expect(s.overrides.custom).toHaveLength(1);
  });
});
