import type { ChangeRow } from '../change/track';
import type { ChangeScan, ScanEnd, ScanRate } from '../change/scanner';
import type { MarkedEvent } from '../events';
import { MAX_BUDGET, MIN_BUDGET, STRATEGY_IDS, type StrategyId } from '../sampling';
import type { CustomConfig } from '../sampling/custom';
import type { Override } from '../sampling/overrides';
import type { RateConfig } from '../sampling/rate';
import type { State, XRayConfig } from '../../state/store';
import type { VideoMeta } from '../video/loadVideo';
import { DEFAULT_LAYOUT, parseLayout, type WorkspaceLayout } from '../workspaceLayout';

export const PROJECT_FORMAT = 'frameblind-project';
export const PROJECT_VERSION = 1;
export const PROJECT_EXTENSION = '.frameblind.json';

/** Identifies the source video. The video itself is never stored in a project. */
export interface ProjectMedia {
  fileName: string;
  sizeBytes: number;
  mimeType: string;
  durationSec: number;
  width: number;
  height: number;
  /** SHA-256 over the size and the first and last MiB; see `FINGERPRINT_METHOD`. */
  fingerprint: string;
  frameRate: { fps: number | null; framePeriodSec: number | null };
}

/** A saved Picture change scan: what was measured and how, not the lane's live state. */
export interface ProjectPictureChange {
  status: ScanEnd;
  rate: ScanRate;
  rows: ChangeRow[];
  reachedSec: number;
  endedAt: number | null;
  activeMs: number;
  limitMs: number;
  wallMs: number;
  error: string | null;
  /** Derived spans, kept for readers of the file; the app recomputes them from `rows`. */
  unscanned: { startSec: number; endSec: number }[];
  coarse: { startSec: number; endSec: number }[];
}

export interface ProjectFile {
  format: typeof PROJECT_FORMAT;
  version: typeof PROJECT_VERSION;
  savedAt: string;
  media: ProjectMedia;
  sampling: {
    budget: number;
    lanes: StrategyId[];
    active: StrategyId;
    compare: boolean;
    uniform: State['uniform'];
    random: State['random'];
    rate: RateConfig;
    /** The custom timestamp text exactly as it was pasted or imported. */
    custom: CustomConfig;
    /** Hand-moved samples per strategy, by index in the algorithm's output. */
    overrides: Record<StrategyId, Override[]>;
  };
  events: { items: MarkedEvent[]; active: string | null; seq: number };
  selection: State['selection'];
  xray: XRayConfig;
  /** `layout` was added after version 1 shipped; a file without it opens with the default. */
  workspace: { view: 'sampling' | 'xray'; layout: WorkspaceLayout };
  pictureChange: ProjectPictureChange | null;
}

export interface SaveInput {
  state: State;
  media: ProjectMedia;
  view: 'sampling' | 'xray';
  layout?: WorkspaceLayout;
  pictureChange: ChangeScan;
  derived: {
    unscanned: { start: number; end: number }[];
    coarse: { start: number; end: number }[];
  };
  savedAt?: Date;
}

const spans = (s: { start: number; end: number }[]) =>
  s.map((x) => ({ startSec: x.start, endSec: x.end }));

export function serializeProject(input: SaveInput): ProjectFile {
  const { state, media, view, pictureChange: pc } = input;
  const finished = pc.status !== 'off' && pc.status !== 'scanning';
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    savedAt: (input.savedAt ?? new Date()).toISOString(),
    media,
    sampling: {
      budget: state.budget,
      lanes: [...state.lanes],
      active: state.active,
      compare: state.compare,
      uniform: state.uniform,
      random: state.random,
      rate: state.rate,
      custom: state.custom,
      overrides: state.overrides,
    },
    events: { items: state.events, active: state.activeEvent, seq: state.eventSeq },
    selection: state.selection,
    xray: state.xray,
    workspace: { view, layout: input.layout ?? DEFAULT_LAYOUT },
    // A scan still running is saved as far as it got, as a cancelled one.
    pictureChange:
      pc.status === 'off'
        ? null
        : {
            status: finished ? (pc.status as ScanEnd) : 'cancelled',
            rate: pc.rate,
            rows: pc.rows.map((r) => ({ ...r })),
            reachedSec: pc.reachedSec,
            endedAt: finished ? pc.endedAt : null,
            activeMs: pc.activeMs,
            limitMs: pc.limitMs,
            wallMs: pc.wallMs,
            error: pc.error,
            unscanned: spans(input.derived.unscanned),
            coarse: spans(input.derived.coarse),
          },
  };
}

/** A project that was read: what can be restored, and what had to be left out or defaulted. */
export interface ParsedProject {
  project: ProjectFile;
  notes: string[];
}

export class ProjectError extends Error {
  constructor(
    message: string,
    readonly kind: 'not-json' | 'not-project' | 'newer-version' | 'invalid',
  ) {
    super(message);
    this.name = 'ProjectError';
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrategy = (v: unknown): v is StrategyId =>
  isStr(v) && (STRATEGY_IDS as string[]).includes(v);

function need<T>(ok: boolean, value: T, what: string): T {
  if (!ok) throw new ProjectError(`The project's ${what} is missing or not valid.`, 'invalid');
  return value;
}

/**
 * Reads a project file. Required parts that are wrong make it fail with a reason; optional parts
 * that are missing or wrong fall back to `defaults` and are listed in `notes`. Unknown fields are
 * ignored.
 */
export function parseProject(text: string, defaults: State): ParsedProject {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ProjectError('This file is not JSON, so it is not a Frameblind project.', 'not-json');
  }
  if (!isObj(data) || data.format !== PROJECT_FORMAT) {
    throw new ProjectError(
      'This JSON file is not a Frameblind project. (An exported report cannot be reopened.)',
      'not-project',
    );
  }
  if (!isNum(data.version) || !Number.isInteger(data.version) || data.version < 1) {
    throw new ProjectError("The project's format version is not valid.", 'invalid');
  }
  if (data.version > PROJECT_VERSION) {
    throw new ProjectError(
      `This project was saved by a newer Frameblind (format version ${data.version}); this one reads version ${PROJECT_VERSION}.`,
      'newer-version',
    );
  }
  const notes: string[] = [];
  const m = data.media;
  const media = need(
    isObj(m) &&
      isStr(m.fileName) &&
      isNum(m.sizeBytes) &&
      isNum(m.durationSec) &&
      m.durationSec > 0 &&
      isNum(m.width) &&
      isNum(m.height) &&
      isStr(m.fingerprint) &&
      /^[0-9a-f]{64}$/.test(m.fingerprint),
    m as Obj,
    'source video identity',
  );
  const fr = isObj(media.frameRate) ? media.frameRate : {};
  const projectMedia: ProjectMedia = {
    fileName: media.fileName as string,
    sizeBytes: media.sizeBytes as number,
    mimeType: isStr(media.mimeType) ? media.mimeType : '',
    durationSec: media.durationSec as number,
    width: media.width as number,
    height: media.height as number,
    fingerprint: media.fingerprint as string,
    frameRate: {
      fps: isNum(fr.fps) ? fr.fps : null,
      framePeriodSec: isNum(fr.framePeriodSec) ? fr.framePeriodSec : null,
    },
  };

  const s = need(isObj(data.sampling), data.sampling as Obj, 'sampling section');
  const budget = need(
    isNum(s.budget) &&
      Number.isInteger(s.budget) &&
      s.budget >= MIN_BUDGET &&
      s.budget <= MAX_BUDGET,
    s.budget as number,
    'frame budget',
  );
  const lanes = need(
    Array.isArray(s.lanes) && s.lanes.length > 0 && s.lanes.every(isStrategy),
    s.lanes as StrategyId[],
    'lane list',
  ).filter((id, i, all) => all.indexOf(id) === i);
  const active = isStrategy(s.active) && lanes.includes(s.active) ? s.active : lanes[0]!;
  const opt = <T>(ok: boolean, value: unknown, fallback: T, what: string): T => {
    if (ok) return value as T;
    notes.push(`${what} was missing or not valid; the default is used.`);
    return fallback;
  };
  const u = s.uniform as Obj | undefined;
  const uniform = opt(
    isObj(u) && (u.endpoints === 'midpoint' || u.endpoints === 'inclusive'),
    u,
    defaults.uniform,
    'Uniform settings',
  );
  const r = s.random as Obj | undefined;
  const random = opt(isObj(r) && isStr(r.seed), r, defaults.random, 'Seeded random settings');
  const rt = s.rate as Obj | undefined;
  const rate = opt(
    isObj(rt) && isNum(rt.fps) && rt.fps > 0 && (rt.overCap === 'spread' || rt.overCap === 'first'),
    rt,
    defaults.rate,
    'Fixed rate settings',
  );
  const c = s.custom as Obj | undefined;
  const custom = opt(
    isObj(c) &&
      isStr(c.raw) &&
      (c.unit === 's' || c.unit === 'ms') &&
      (c.source === null || isStr(c.source)),
    c,
    defaults.custom,
    'Custom timestamps',
  );
  const overrides = { ...defaults.overrides };
  if (isObj(s.overrides)) {
    for (const id of STRATEGY_IDS) {
      const list = s.overrides[id];
      if (list === undefined) continue;
      const ok =
        Array.isArray(list) &&
        list.every(
          (o) =>
            isObj(o) &&
            isNum(o.baseIndex) &&
            Number.isInteger(o.baseIndex) &&
            o.baseIndex >= 0 &&
            isNum(o.time) &&
            o.time >= 0 &&
            // Moved samples are rounded to the microsecond, which can land just past the end.
            o.time <= projectMedia.durationSec + 1e-6,
        );
      if (ok)
        overrides[id] = (list as Obj[]).map((o) => ({
          baseIndex: o.baseIndex as number,
          time: o.time as number,
        }));
      else notes.push(`Moved samples of ${id} were not valid and are not restored.`);
    }
  } else if (s.overrides !== undefined)
    notes.push('Moved samples were not valid and are not restored.');

  const e = isObj(data.events) ? data.events : null;
  if (!e && data.events !== undefined) notes.push('Events were not valid and are not restored.');
  const rawEvents = e && Array.isArray(e.items) ? e.items : [];
  const items: MarkedEvent[] = [];
  for (const ev of rawEvents) {
    if (
      isObj(ev) &&
      isStr(ev.id) &&
      isStr(ev.label) &&
      isNum(ev.start) &&
      isNum(ev.end) &&
      ev.start >= 0 &&
      ev.end >= ev.start &&
      ev.end <= projectMedia.durationSec + 1e-6 &&
      !items.some((x) => x.id === ev.id)
    ) {
      items.push({ id: ev.id, label: ev.label, start: ev.start, end: ev.end });
    } else notes.push('An event that was not valid is left out.');
  }
  const activeEvent =
    e && isStr(e.active) && items.some((x) => x.id === e.active)
      ? e.active
      : (items[0]?.id ?? null);
  // Event ids stay unique: the counter never falls below a number already used.
  const used = items.map((x) => Number(/^event-(\d+)$/.exec(x.id)?.[1] ?? 0));
  const seq = Math.max(e && isNum(e.seq) ? Math.floor(e.seq) : 0, ...used, 0);

  const sel = data.selection;
  const selection =
    isObj(sel) &&
    isStrategy(sel.strategy) &&
    lanes.includes(sel.strategy) &&
    isNum(sel.baseIndex) &&
    Number.isInteger(sel.baseIndex) &&
    sel.baseIndex >= 0
      ? { strategy: sel.strategy, baseIndex: sel.baseIndex }
      : { strategy: active, baseIndex: 0 };

  const x = data.xray as Obj | undefined;
  const xray = opt(
    isObj(x) &&
      isStr(x.adapterId) &&
      isNum(x.targetWidth) &&
      isNum(x.targetHeight) &&
      isNum(x.patchSize) &&
      x.patchSize > 0 &&
      (x.resizeMode === 'stretch' || x.resizeMode === 'cover' || x.resizeMode === 'contain'),
    x,
    defaults.xray,
    'Token X-Ray settings',
  );
  const w = isObj(data.workspace) ? data.workspace : {};
  const view = w.view === 'xray' ? 'xray' : 'sampling';
  const layout = parseLayout(w.layout);

  let pictureChange: ProjectPictureChange | null = null;
  const pc = data.pictureChange;
  if (isObj(pc)) {
    const ends: ScanEnd[] = ['done', 'cancelled', 'time-limit', 'stalled', 'failed'];
    const rows = Array.isArray(pc.rows) ? pc.rows : null;
    const rowsOk =
      rows !== null &&
      rows.every(
        (row, i) =>
          isObj(row) &&
          isNum(row.from) &&
          isNum(row.to) &&
          isNum(row.score) &&
          row.to > row.from &&
          row.from >= 0 &&
          row.to <= projectMedia.durationSec + 1e-6 &&
          row.score >= 0 &&
          row.score <= 1 &&
          (i === 0 || (row.from as number) >= ((rows[i - 1] as Obj).to as number) - 1e-6),
      );
    if (ends.includes(pc.status as ScanEnd) && (pc.rate === 4 || pc.rate === 1) && rowsOk) {
      const num = (v: unknown) => (isNum(v) ? v : 0);
      const spanList = (v: unknown) =>
        Array.isArray(v)
          ? v.filter(
              (s): s is { startSec: number; endSec: number } =>
                isObj(s) && isNum(s.startSec) && isNum(s.endSec),
            )
          : [];
      pictureChange = {
        status: pc.status as ScanEnd,
        rate: pc.rate,
        rows: (rows as Obj[]).map((row) => ({
          from: row.from as number,
          to: row.to as number,
          score: row.score as number,
        })),
        reachedSec: num(pc.reachedSec),
        endedAt: isNum(pc.endedAt) ? pc.endedAt : null,
        activeMs: num(pc.activeMs),
        limitMs: num(pc.limitMs),
        wallMs: num(pc.wallMs),
        error: isStr(pc.error) ? pc.error : null,
        unscanned: spanList(pc.unscanned),
        coarse: spanList(pc.coarse),
      };
    } else notes.push('The Picture change measurements were not valid and are not restored.');
  } else if (pc !== null && pc !== undefined) {
    notes.push('The Picture change measurements were not valid and are not restored.');
  }

  return {
    project: {
      format: PROJECT_FORMAT,
      version: PROJECT_VERSION,
      savedAt: isStr(data.savedAt) ? data.savedAt : '',
      media: projectMedia,
      sampling: {
        budget,
        lanes,
        active,
        compare: s.compare !== false,
        uniform,
        random,
        rate,
        custom,
        overrides,
      },
      events: { items, active: activeEvent, seq },
      selection,
      xray,
      workspace: { view, layout },
      pictureChange,
    },
    notes: [...new Set(notes)],
  };
}

/** The document state a project restores. */
export function stateFromProject(p: ProjectFile, base: State): State {
  return {
    ...base,
    budget: p.sampling.budget,
    lanes: p.sampling.lanes,
    active: p.sampling.active,
    compare: p.sampling.compare,
    uniform: p.sampling.uniform,
    random: p.sampling.random,
    rate: p.sampling.rate,
    custom: p.sampling.custom,
    overrides: p.sampling.overrides,
    events: p.events.items,
    activeEvent: p.events.active,
    eventSeq: p.events.seq,
    selection: p.selection,
    xray: p.xray,
  };
}

/** The live scan a saved one restores. It is not scanning, so nothing plays until asked. */
export function scanFromProject(pc: ProjectPictureChange): ChangeScan {
  return {
    status: pc.status,
    hold: null,
    rate: pc.rate,
    rows: pc.rows,
    reachedSec: pc.reachedSec,
    endedAt: pc.endedAt,
    activeMs: pc.activeMs,
    limitMs: pc.limitMs,
    wallMs: pc.wallMs,
    error: pc.error,
  };
}

export type MediaMatch = { kind: 'same' } | { kind: 'different'; differences: string[] };

/**
 * Whether a chosen video is the one a project was saved with. The fingerprint decides; the other
 * fields only explain a mismatch. Duration is compared within a frame, since browsers differ.
 */
export function compareMedia(
  saved: ProjectMedia,
  chosen: Omit<ProjectMedia, 'frameRate'>,
): MediaMatch {
  const differences: string[] = [];
  if (saved.sizeBytes !== chosen.sizeBytes)
    differences.push(`size ${saved.sizeBytes} vs ${chosen.sizeBytes} bytes`);
  if (Math.abs(saved.durationSec - chosen.durationSec) > 0.05) {
    differences.push(
      `duration ${saved.durationSec.toFixed(3)} vs ${chosen.durationSec.toFixed(3)} s`,
    );
  }
  if (saved.width !== chosen.width || saved.height !== chosen.height) {
    differences.push(`picture ${saved.width}×${saved.height} vs ${chosen.width}×${chosen.height}`);
  }
  if (saved.fingerprint !== chosen.fingerprint) {
    if (!differences.length) differences.push('contents differ (fingerprint)');
    return { kind: 'different', differences };
  }
  return { kind: 'same' };
}

export function mediaFromMeta(meta: VideoMeta, fingerprint: string): ProjectMedia {
  return {
    fileName: meta.fileName,
    sizeBytes: meta.sizeBytes,
    mimeType: meta.mimeType,
    durationSec: meta.duration,
    width: meta.width,
    height: meta.height,
    fingerprint,
    frameRate: { fps: meta.frameRate.fps, framePeriodSec: meta.frameRate.framePeriod },
  };
}

export function projectFileName(videoName: string): string {
  const stem = videoName.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_') || 'video';
  return `${stem}${PROJECT_EXTENSION}`;
}

/**
 * A project applied to a video other than the one it was saved with: its settings, without the
 * moved samples, Picture change measurements or anything that does not fit the new video's length.
 */
export function settingsOnly(p: ProjectFile, duration: number): ProjectFile {
  const items = p.events.items.filter((e) => e.end <= duration + 1e-6);
  const active = items.some((e) => e.id === p.events.active)
    ? p.events.active
    : (items[0]?.id ?? null);
  const overrides = Object.fromEntries(
    Object.keys(p.sampling.overrides).map((k) => [k, []]),
  ) as unknown as ProjectFile['sampling']['overrides'];
  return {
    ...p,
    sampling: { ...p.sampling, overrides },
    events: { ...p.events, items, active },
    selection: { strategy: p.sampling.active, baseIndex: 0 },
    pictureChange: null,
  };
}
