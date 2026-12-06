import { roundTime } from '../time';
import type { SamplingStrategy } from './types';

export type CustomUnit = 's' | 'ms';

export interface CustomConfig {
  /** The pasted or imported text, exactly as given. */
  raw: string;
  unit: CustomUnit;
  /** File name it was imported from, or null when pasted. */
  source: string | null;
}

/** Most timestamps one custom list may put on the timeline; the rest are reported, not used. */
export const MAX_CUSTOM = 64;

export type EntryStatus = 'ok' | 'invalid' | 'negative' | 'beyond-end' | 'duplicate' | 'over-limit';

export interface CustomEntry {
  /** 1-based line (text and CSV) or item (JSON) the value came from. */
  position: number;
  text: string;
  /** Seconds after unit conversion and rounding to 1 µs; null when unreadable. */
  time: number | null;
  status: EntryStatus;
  /** For a duplicate: the position of the entry it repeats. */
  duplicateOf?: number;
}

export type CustomFormat = 'empty' | 'list' | 'csv' | 'json';

export interface CustomParse {
  format: CustomFormat;
  /** `line` for text and CSV, `item` for JSON. */
  positionKind: 'line' | 'item';
  /** The CSV column or JSON key read, if any. */
  field: string | null;
  entries: CustomEntry[];
  /** Timestamps used, sorted, at most MAX_CUSTOM. */
  times: number[];
  /** True when the readable values were not already in ascending order. */
  reordered: boolean;
  /** Values that rounding to 1 µs changed. */
  rounded: number;
  /** Why nothing could be read at all, e.g. malformed JSON. */
  error: string | null;
  warnings: string[];
}

const TIME_KEYS = [
  'time',
  'times',
  'timestamp',
  'timestamps',
  't',
  'seconds',
  'second',
  'sec',
  'secs',
  's',
  'time_s',
  'time_sec',
  'timestamp_s',
  'pts_time',
  'ms',
  'time_ms',
  'timestamp_ms',
  'milliseconds',
];
const MS_KEY = /(^|_)(ms|millis|milliseconds)$/;

/** `12.5`, `-1`, `1e3`, or clock form `m:ss(.fff)` / `h:mm:ss(.fff)`. Null when unreadable. */
export function parseTimeToken(token: string): number | null {
  const s = token
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .trim();
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return Number(s);
  const clock = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(s);
  if (clock) {
    const [, h, m, sec] = clock;
    if (Number(sec) >= 60 || (h !== undefined && Number(m) >= 60)) return null;
    return Number(h ?? 0) * 3600 + Number(m) * 60 + Number(sec);
  }
  return null;
}

interface RawValue {
  position: number;
  text: string;
  value: number | null;
}

function fromJson(text: string): {
  values: RawValue[];
  field: string | null;
  error: string | null;
} {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { values: [], field: null, error: `Not valid JSON: ${(e as Error).message}` };
  }
  let field: string | null = null;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    const key = Object.keys(obj).find(
      (k) => TIME_KEYS.includes(k.toLowerCase()) && Array.isArray(obj[k]),
    );
    const list = key ? obj[key] : undefined;
    if (!key || !Array.isArray(list)) {
      return {
        values: [],
        field: null,
        error: 'JSON object has no timestamp list. Use an array, or a key such as "timestamps".',
      };
    }
    field = key;
    data = list;
  }
  if (!Array.isArray(data)) {
    return { values: [], field: null, error: 'JSON must be an array of timestamps.' };
  }
  let itemKey: string | null = null;
  const values = data.map((item, i): RawValue => {
    const position = i + 1;
    if (typeof item === 'number') return { position, text: String(item), value: item };
    if (typeof item === 'string') return { position, text: item, value: parseTimeToken(item) };
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const k = Object.keys(item).find((key) => TIME_KEYS.includes(key.toLowerCase()));
      if (k) {
        itemKey ??= k;
        const v = (item as Record<string, unknown>)[k];
        if (typeof v === 'number') return { position, text: String(v), value: v };
        if (typeof v === 'string') return { position, text: v, value: parseTimeToken(v) };
      }
    }
    return { position, text: JSON.stringify(item) ?? String(item), value: null };
  });
  return {
    values,
    field: itemKey ? (field ? `${field}[].${itemKey}` : itemKey) : field,
    error: null,
  };
}

/**
 * Splits one CSV row, keeping delimiters inside double quotes and unescaping `""`. A quote
 * opens a quoted cell only at the start of the cell; elsewhere (`12" tile`) it is literal. `open` is
 * true when a quoted cell is still open at the end of the line, i.e. it continues on the next.
 */
function splitRow(line: string, delim: string): { cells: string[]; open: boolean } {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  // Whether the cell has anything but whitespace yet, so a quote there is literal.
  let started = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (line[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === delim) {
      cells.push(cell.trim());
      cell = '';
      started = false;
    } else if (ch === '"' && !started) {
      quoted = true;
      started = true;
    } else {
      cell += ch;
      if (ch.trim()) started = true;
    }
  }
  cells.push(cell.trim());
  return { cells, open: quoted };
}

/** A header cell is a name: it has a letter, is not a time, and is not a number spelled out. */
const isNameCell = (cell: string) =>
  /[a-z_]/i.test(cell) &&
  parseTimeToken(cell) === null &&
  !/^[+-]?(nan|inf|infinity|null|undefined)$/i.test(cell);

function fromCsv(
  lines: { n: number; text: string }[],
): { values: RawValue[]; field: string | null; error: string | null } | null {
  const head = lines[0]!.text;
  const delim = [',', '\t', ';'].find((d) => head.includes(d)) ?? ',';
  const { cells } = splitRow(head, delim);
  const header = cells.map((h) => h.toLowerCase());
  // A header row names a timestamp column, or every cell in it is a name or blank.
  const named = cells.every((c) => c === '' || isNameCell(c)) && cells.some(isNameCell);
  if (!header.some((h) => TIME_KEYS.includes(h)) && !named) return null;
  let col = header.findIndex((h) => TIME_KEYS.includes(h));
  if (col < 0 && header.length === 1) col = 0;
  if (col < 0) {
    return {
      values: [],
      field: null,
      error: `No timestamp column in "${head}". Name one: time, timestamp, seconds or pts_time.`,
    };
  }
  // Quoted cells that run over several lines are not supported: rather than guess where the
  // row ends, the whole file is rejected.
  const split = lines.map((l) => ({ ...l, ...splitRow(l.text, delim) }));
  const open = split.find((l) => l.open);
  if (open) {
    return {
      values: [],
      field: null,
      error: `Line ${open.n} has a quoted cell that continues on the next line. Cells that span lines are not supported; put each row on one line.`,
    };
  }
  const values = split.slice(1).map(({ n, text, cells: row }): RawValue => {
    const cell = row[col] ?? '';
    return { position: n, text: cell || text, value: parseTimeToken(cell) };
  });
  return { values, field: cells[col] ?? null, error: null };
}

/**
 * Reads a timestamp list and validates it against the clip, without changing the input.
 * Every entry keeps where it came from and why it was or was not used. Invalid, negative and
 * beyond-the-end values are excluded, never clamped; a value equal to the duration is kept.
 * Duplicates (equal after rounding to 1 µs) keep the first. Used values are sorted.
 */
export function parseCustom(raw: string, unit: CustomUnit, duration: number): CustomParse {
  // Lane headers and the inspector ask on every render; the answer only changes with the input.
  const c = lastParse;
  if (c && c.raw === raw && c.unit === unit && c.duration === duration) return c.parse;
  const parse = readCustom(raw, unit, duration);
  lastParse = { raw, unit, duration, parse };
  return parse;
}

let lastParse: { raw: string; unit: CustomUnit; duration: number; parse: CustomParse } | null =
  null;

function readCustom(raw: string, unit: CustomUnit, duration: number): CustomParse {
  const result: CustomParse = {
    format: 'empty',
    positionKind: 'line',
    field: null,
    entries: [],
    times: [],
    reordered: false,
    rounded: 0,
    error: null,
    warnings: [],
  };
  const text = raw.replace(/^\uFEFF/, '').trim();
  if (!text) return result;

  let values: RawValue[];
  if (text.startsWith('[') || text.startsWith('{')) {
    result.format = 'json';
    result.positionKind = 'item';
    const r = fromJson(text);
    values = r.values;
    result.field = r.field;
    result.error = r.error;
  } else {
    const lines = raw
      .replace(/^\uFEFF/, '')
      .split(/\r\n|\r|\n/)
      .map((t, i) => ({ n: i + 1, text: t.trim() }))
      .filter((l) => l.text && !l.text.startsWith('#'));
    if (lines.length === 0) return result;
    const csv = fromCsv(lines);
    if (csv) {
      result.format = 'csv';
      values = csv.values;
      result.field = csv.field;
      result.error = csv.error;
    } else {
      result.format = 'list';
      const tokens = lines.map(({ n, text: line }) => ({
        n,
        toks: line.split(/[\s,;]+/).filter(Boolean),
      }));
      // One per line is numbered by line; several on a line are numbered in order.
      const byItem = tokens.some((l) => l.toks.length > 1);
      if (byItem) result.positionKind = 'item';
      let item = 0;
      values = tokens.flatMap(({ n, toks }) =>
        toks.map((tok) => ({
          position: byItem ? ++item : n,
          text: tok,
          value: parseTimeToken(tok),
        })),
      );
    }
  }
  if (result.field && MS_KEY.test(result.field.toLowerCase()) && unit === 's') {
    result.warnings.push(
      `"${result.field}" looks like milliseconds, but values are read as seconds.`,
    );
  }

  const seen = new Map<number, number>();
  let last = -Infinity;
  for (const v of values) {
    const entry: CustomEntry = {
      position: v.position,
      text: v.text,
      time: null,
      status: 'invalid',
    };
    result.entries.push(entry);
    if (v.value === null || !Number.isFinite(v.value)) continue;
    const secs = unit === 'ms' ? v.value / 1000 : v.value;
    const t = roundTime(secs);
    if (t !== secs) result.rounded++;
    entry.time = t;
    if (t < last) result.reordered = true;
    last = Math.max(last, t);
    if (t < 0) entry.status = 'negative';
    else if (Number.isFinite(duration) && duration > 0 && t > duration) entry.status = 'beyond-end';
    else if (seen.has(t)) {
      entry.status = 'duplicate';
      entry.duplicateOf = seen.get(t);
    } else {
      entry.status = 'ok';
      seen.set(t, v.position);
    }
  }

  const numeric = result.entries.filter((e) => e.time !== null);
  const beyond = numeric.filter((e) => e.status === 'beyond-end').length;
  if (
    unit === 's' &&
    result.warnings.length === 0 &&
    duration > 0 &&
    beyond * 2 >= numeric.length &&
    beyond > 0 &&
    numeric.every((e) => e.time! >= 0 && e.time! / 1000 <= duration)
  ) {
    result.warnings.push('Most values are past the end of the clip but would fit as milliseconds.');
  }

  const ok = result.entries.filter((e) => e.status === 'ok');
  const byTime = [...ok].sort((a, b) => a.time! - b.time! || a.position - b.position);
  for (const e of byTime.slice(MAX_CUSTOM)) e.status = 'over-limit';
  result.times = byTime.slice(0, MAX_CUSTOM).map((e) => e.time!);
  return result;
}

export interface CustomCounts {
  read: number;
  used: number;
  invalid: number;
  negative: number;
  beyondEnd: number;
  duplicate: number;
  overLimit: number;
}

export function countEntries(parse: CustomParse): CustomCounts {
  const n = (s: EntryStatus) => parse.entries.filter((e) => e.status === s).length;
  return {
    read: parse.entries.length,
    used: parse.times.length,
    invalid: n('invalid'),
    negative: n('negative'),
    beyondEnd: n('beyond-end'),
    duplicate: n('duplicate'),
    overLimit: n('over-limit'),
  };
}

export const customStrategy: SamplingStrategy<CustomConfig> = {
  id: 'custom',
  label: 'Custom',
  summary: 'Your own timestamps, pasted or imported. The frame budget does not apply.',
  defaultConfig: { raw: '', unit: 's', source: null },
  sample(input, config) {
    return parseCustom(config.raw, config.unit, input.duration).times;
  },
};
