import { DEFAULT_LAYOUT } from '../workspaceLayout';
import { describe, expect, it } from 'vitest';
import { initialState, reducer } from '../../state/store';
import { fingerprintParts, FINGERPRINT_BYTES } from './fingerprint';
import {
  compareMedia,
  parseProject,
  PROJECT_VERSION,
  scanFromProject,
  serializeProject,
  settingsOnly,
  stateFromProject,
  type ProjectMedia,
} from './format';

const media: ProjectMedia = {
  fileName: 'clip.mp4',
  sizeBytes: 1000,
  mimeType: 'video/mp4',
  durationSec: 10,
  width: 1920,
  height: 1080,
  fingerprint: 'a'.repeat(64),
  frameRate: { fps: 25, framePeriodSec: 0.04 },
};

function worked() {
  let s = reducer(initialState, { type: 'lane', strategy: 'custom', on: true });
  s = reducer(s, { type: 'custom', config: { raw: '0.5\n1,5\n9', unit: 's', source: 'ts.csv' } });
  s = reducer(s, { type: 'replace', strategy: 'uniform', baseIndex: 2, time: 3.21 });
  s = reducer(s, { type: 'event-add', event: { start: 1, end: 2 }, label: 'A' });
  s = reducer(s, { type: 'event-add', event: { start: 1.5, end: 4 }, label: 'B' });
  s = reducer(s, { type: 'event-select', id: 'event-1' });
  s = reducer(s, { type: 'xray', patch: { patchSize: 14 } });
  return s;
}

const scan = {
  status: 'done' as const,
  hold: null,
  rate: 4 as const,
  rows: [
    { from: 0, to: 0.08, score: 0.01 },
    { from: 0.08, to: 0.9, score: 0.3 },
  ],
  reachedSec: 0.9,
  endedAt: 0.9,
  activeMs: 2500,
  limitMs: 18750,
  wallMs: 3000,
  error: null,
};

const save = () =>
  serializeProject({
    state: worked(),
    media,
    view: 'xray',
    pictureChange: scan,
    derived: { unscanned: [{ start: 0.9, end: 10 }], coarse: [{ start: 0.08, end: 0.9 }] },
    savedAt: new Date('2026-12-01T00:00:00Z'),
  });

describe('project round trip', () => {
  it('keeps a sample moved to an end that rounds up by a microsecond', () => {
    const short = { ...media, durationSec: 9.9999996 };
    const s = reducer(initialState, {
      type: 'replace',
      strategy: 'uniform',
      baseIndex: 7,
      time: 10,
    });
    const file = serializeProject({
      state: s,
      media: short,
      view: 'sampling',
      pictureChange: { ...scan, status: 'off' },
      derived: { unscanned: [], coarse: [] },
    });
    const { project, notes } = parseProject(JSON.stringify(file), initialState);
    expect(notes).toEqual([]);
    expect(project.sampling.overrides.uniform).toEqual([{ baseIndex: 7, time: 10 }]);
  });

  it('restores sampling, custom text, moved samples, events, X-Ray, view and the scan', () => {
    const text = JSON.stringify(save());
    const { project, notes } = parseProject(text, initialState);
    expect(notes).toEqual([]);
    const s = stateFromProject(project, initialState);
    const w = worked();
    expect(s.lanes).toEqual(w.lanes);
    expect(s.custom.raw).toBe('0.5\n1,5\n9');
    expect(s.overrides.uniform).toEqual([{ baseIndex: 2, time: 3.21 }]);
    expect(s.events.map((e) => e.label)).toEqual(['A', 'B']);
    expect(s.activeEvent).toBe('event-1');
    expect(s.eventSeq).toBe(2);
    expect(s.xray.patchSize).toBe(14);
    expect(project.workspace.view).toBe('xray');
    expect(scanFromProject(project.pictureChange!).rows).toEqual(scan.rows);
    expect(project.pictureChange!.coarse).toEqual([{ startSec: 0.08, endSec: 0.9 }]);
    // A new event after reopening does not reuse an id.
    const next = reducer(s, { type: 'event-add', event: { start: 5, end: 6 } });
    expect(next.events.at(-1)!.id).toBe('event-3');
  });

  it('keeps the workspace layout, and opens a file saved without one with the default', () => {
    const layout = { folded: ['random' as const], findingsOpen: false, stageShare: 0.62 };
    const file = { ...save(), workspace: { view: 'sampling' as const, layout } };
    expect(parseProject(JSON.stringify(file), initialState).project.workspace.layout).toEqual(
      layout,
    );
    expect(save().workspace.layout).toEqual(DEFAULT_LAYOUT);
    const old = { ...save(), workspace: { view: 'sampling' } };
    const read = parseProject(JSON.stringify(old), initialState);
    expect(read.project.workspace.layout).toEqual(DEFAULT_LAYOUT);
    expect(read.notes).toEqual([]);
  });

  it('saves a scan still running as cancelled, and no scan as null', () => {
    const running = serializeProject({
      state: initialState,
      media,
      view: 'sampling',
      pictureChange: { ...scan, status: 'scanning', endedAt: null },
      derived: { unscanned: [], coarse: [] },
    });
    expect(running.pictureChange!.status).toBe('cancelled');
    const none = serializeProject({
      state: initialState,
      media,
      view: 'sampling',
      pictureChange: { ...scan, status: 'off' },
      derived: { unscanned: [], coarse: [] },
    });
    expect(none.pictureChange).toBeNull();
  });
});

describe('reading bad project files', () => {
  it('names why a file cannot be opened', () => {
    expect(() => parseProject('not json', initialState)).toThrow(/not JSON/);
    expect(() => parseProject('{"format":"x"}', initialState)).toThrow(/not a Frameblind project/);
    const newer = { ...save(), version: PROJECT_VERSION + 1 };
    expect(() => parseProject(JSON.stringify(newer), initialState)).toThrow(/newer Frameblind/);
    const noMedia = { ...save(), media: { fileName: 'x' } };
    expect(() => parseProject(JSON.stringify(noMedia), initialState)).toThrow(/source video/);
    const badBudget = save();
    badBudget.sampling.budget = 999;
    expect(() => parseProject(JSON.stringify(badBudget), initialState)).toThrow(/frame budget/);
  });

  it('falls back with a note for optional parts that are missing or wrong', () => {
    const p = save() as unknown as Record<string, unknown>;
    delete p.xray;
    (p.sampling as Record<string, unknown>).rate = { fps: -1 };
    (p.pictureChange as Record<string, unknown>).rows = [{ from: 2, to: 1, score: 0 }];
    (p.events as { items: unknown[] }).items.push({ id: 'event-9', label: 'x', start: 5, end: 99 });
    const { project, notes } = parseProject(JSON.stringify(p), initialState);
    expect(project.xray).toEqual(initialState.xray);
    expect(project.sampling.rate).toEqual(initialState.rate);
    expect(project.pictureChange).toBeNull();
    expect(project.events.items).toHaveLength(2);
    expect(notes.join(' ')).toMatch(/Token X-Ray/);
    expect(notes.join(' ')).toMatch(/Fixed rate/);
    expect(notes.join(' ')).toMatch(/Picture change/);
    expect(notes.join(' ')).toMatch(/event/);
  });

  it('ignores unknown fields', () => {
    const p = { ...save(), extra: { anything: true } };
    expect(parseProject(JSON.stringify(p), initialState).notes).toEqual([]);
  });
});

describe('media identity', () => {
  it('accepts the same fingerprint and explains a different one', () => {
    expect(compareMedia(media, media)).toEqual({ kind: 'same' });
    const other = { ...media, sizeBytes: 2000, fingerprint: 'b'.repeat(64) };
    const m = compareMedia(media, other);
    expect(m.kind).toBe('different');
    expect(m.kind === 'different' && m.differences[0]).toMatch(/size/);
    expect(compareMedia(media, { ...media, fingerprint: 'c'.repeat(64) })).toEqual({
      kind: 'different',
      differences: ['contents differ (fingerprint)'],
    });
  });
  it('hashes the whole of a small file and the two ends of a large one', () => {
    expect(fingerprintParts(100)).toEqual([{ start: 0, end: 100 }]);
    const big = 10 * FINGERPRINT_BYTES;
    expect(fingerprintParts(big)).toEqual([
      { start: 0, end: FINGERPRINT_BYTES },
      { start: big - FINGERPRINT_BYTES, end: big },
    ]);
  });
});

describe('settingsOnly', () => {
  it('drops measurements, moved samples and events past the new end', () => {
    const p = settingsOnly(save(), 1.8);
    expect(p.pictureChange).toBeNull();
    expect(p.sampling.overrides.uniform).toEqual([]);
    expect(p.sampling.custom.raw).toBe('0.5\n1,5\n9');
    expect(p.events.items).toEqual([]);
    expect(p.events.active).toBeNull();
    const keep = settingsOnly(save(), 10);
    expect(keep.events.items.map((e) => e.label)).toEqual(['A', 'B']);
    expect(keep.events.active).toBe('event-1');
  });
});
