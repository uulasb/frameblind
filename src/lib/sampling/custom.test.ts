import { describe, expect, it } from 'vitest';
import { countEntries, customStrategy, MAX_CUSTOM, parseCustom, parseTimeToken } from './custom';

const statuses = (raw: string, d = 10, unit: 's' | 'ms' = 's') =>
  parseCustom(raw, unit, d).entries.map((e) => e.status);

describe('timestamp tokens', () => {
  it('reads decimals, exponents and clock times', () => {
    expect(parseTimeToken('1.5')).toBe(1.5);
    expect(parseTimeToken('.25')).toBe(0.25);
    expect(parseTimeToken('2.')).toBe(2);
    expect(parseTimeToken('1e1')).toBe(10);
    expect(parseTimeToken('-3')).toBe(-3);
    expect(parseTimeToken('"4"')).toBe(4);
    expect(parseTimeToken('1:02.5')).toBe(62.5);
    expect(parseTimeToken('1:00:01')).toBe(3601);
  });

  it('rejects anything else', () => {
    for (const t of ['', 'abc', '1,5', '1.2.3', '0:60', '1:60:00', 'NaN', 'Infinity', '0x10']) {
      expect(parseTimeToken(t)).toBeNull();
    }
  });
});

describe('custom timestamp lists', () => {
  it('reads a pasted list split by spaces, commas, semicolons or lines', () => {
    const p = parseCustom('0.5, 1\n2;3  4', 's', 10);
    expect(p.format).toBe('list');
    expect(p.times).toEqual([0.5, 1, 2, 3, 4]);
    expect(p.positionKind).toBe('item');
    expect(p.entries.map((e) => e.position)).toEqual([1, 2, 3, 4, 5]);
  });

  it('keeps 0 and the exact duration, excludes negative and beyond-the-end values', () => {
    expect(statuses('0 10 -0.1 10.000001')).toEqual(['ok', 'ok', 'negative', 'beyond-end']);
    expect(parseCustom('0 10 -0.1 10.000001', 's', 10).times).toEqual([0, 10]);
  });

  it('flags invalid entries with their line', () => {
    const p = parseCustom('1\nfoo\n2', 's', 10);
    expect(p.entries[1]).toMatchObject({ position: 2, text: 'foo', status: 'invalid', time: null });
    expect(p.times).toEqual([1, 2]);
  });

  it('keeps the first of duplicates equal at 1 µs and points to it', () => {
    const p = parseCustom('1\n2\n1.0000001\n2', 's', 10);
    expect(p.entries.map((e) => e.status)).toEqual(['ok', 'ok', 'duplicate', 'duplicate']);
    expect(p.entries[2]!.duplicateOf).toBe(1);
    expect(p.entries[3]!.duplicateOf).toBe(2);
    expect(p.times).toEqual([1, 2]);
  });

  it('sorts used values and says the input was reordered', () => {
    const p = parseCustom('3 1 2', 's', 10);
    expect(p.times).toEqual([1, 2, 3]);
    expect(p.reordered).toBe(true);
    expect(parseCustom('1 2 3', 's', 10).reordered).toBe(false);
  });

  it('counts values changed by rounding to 1 µs', () => {
    const p = parseCustom('1.0000004 2', 's', 10);
    expect(p.times).toEqual([1, 2]);
    expect(p.rounded).toBe(1);
  });

  it('converts milliseconds', () => {
    expect(parseCustom('500 1500 12000', 'ms', 10).times).toEqual([0.5, 1.5]);
    expect(statuses('500 1500 12000', 10, 'ms')).toEqual(['ok', 'ok', 'beyond-end']);
  });

  it('ignores blank lines and # comments, and a byte-order mark', () => {
    expect(parseCustom('\uFEFF# frames\n\n1\n  \n2\n', 's', 10).times).toEqual([1, 2]);
  });

  it('uses the first MAX_CUSTOM timestamps in time order and reports the rest', () => {
    const raw = Array.from({ length: MAX_CUSTOM + 3 }, (_, i) => (MAX_CUSTOM + 2 - i) / 10).join(
      '\n',
    );
    const p = parseCustom(raw, 's', 100);
    expect(p.times).toHaveLength(MAX_CUSTOM);
    expect(p.times[0]).toBe(0);
    expect(countEntries(p).overLimit).toBe(3);
    expect(p.entries.slice(0, 3).every((e) => e.status === 'over-limit')).toBe(true);
  });

  it('returns nothing for empty input', () => {
    expect(parseCustom('  \n ', 's', 10)).toMatchObject({
      format: 'empty',
      times: [],
      error: null,
    });
  });

  it('returns nothing for comments only', () => {
    expect(parseCustom('# from ffprobe\n# none', 's', 10)).toMatchObject({
      format: 'empty',
      entries: [],
      times: [],
    });
  });
});

describe('CSV', () => {
  it('reads a named time column and reports its name', () => {
    const p = parseCustom('frame,pts_time,kind\n0,0.0,I\n12,0.5,P\n24,1.0,P', 's', 10);
    expect(p.format).toBe('csv');
    expect(p.field).toBe('pts_time');
    expect(p.times).toEqual([0, 0.5, 1]);
    expect(p.entries[0]!.position).toBe(2);
  });

  it('reads a single column with any header', () => {
    expect(parseCustom('when\n1\n2', 's', 10).times).toEqual([1, 2]);
  });

  it('accepts tab and semicolon delimiters and quoted cells', () => {
    expect(parseCustom('id\ttime\na\t1\nb\t2', 's', 10).times).toEqual([1, 2]);
    expect(parseCustom('"id";"Timestamp"\n"a";"1.5"', 's', 10).times).toEqual([1.5]);
  });

  it('says so when no column holds timestamps', () => {
    const p = parseCustom('a,b\n1,2', 's', 10);
    expect(p.error).toMatch(/No timestamp column/);
    expect(p.times).toEqual([]);
  });

  it('warns when the column name says milliseconds but values are read as seconds', () => {
    expect(parseCustom('timestamp_ms\n500', 's', 10).warnings).toHaveLength(1);
    expect(parseCustom('timestamp_ms\n500', 'ms', 10).warnings).toHaveLength(0);
  });

  it('does not take numbers with exponents for a header', () => {
    expect(parseCustom('1e0\n2e0', 's', 10).format).toBe('list');
  });

  it('keeps delimiters inside quoted cells', () => {
    const p = parseCustom('label,time\n"a, b",1.5\n"say ""hi""",2', 's', 10);
    expect(p.times).toEqual([1.5, 2]);
  });

  it('takes a header with a blank cell for a header', () => {
    expect(parseCustom(',value\n0,1.5\n1,2.5', 's', 10).error).toMatch(/No timestamp column/);
  });

  it('reads a quote inside an unquoted cell literally', () => {
    expect(parseCustom('label\ttime\n12" tile\t1.5\nbox\t2', 's', 10).times).toEqual([1.5, 2]);
  });

  it('splits long cells full of quotes in linear time', () => {
    const meta = '{"k":"v"}'.repeat(20_000);
    const raw = `time\tmeta\n${Array.from({ length: 20 }, (_, i) => `${i * 0.1}\t${meta}`).join('\n')}`;
    const t0 = performance.now();
    expect(parseCustom(raw, 's', 10).times).toHaveLength(20);
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  it('rejects a quoted cell that continues on the next line', () => {
    const p = parseCustom('label,time\n"two\nlines",1.5\nok,2', 's', 10);
    expect(p.error).toMatch(/^Line 2 has a quoted cell that continues on the next line/);
    expect(p.entries).toEqual([]);
    expect(p.times).toEqual([]);
  });

  it('does not take a list starting with a bad value for a header', () => {
    const p = parseCustom('NaN, 0.5, 1.5', 's', 10);
    expect(p.format).toBe('list');
    expect(p.times).toEqual([0.5, 1.5]);
    expect(p.entries[0]!.status).toBe('invalid');
  });
});

describe('JSON', () => {
  it('reads an array of numbers or numeric strings', () => {
    const p = parseCustom('[0.5, "1.5", 2]', 's', 10);
    expect(p.format).toBe('json');
    expect(p.positionKind).toBe('item');
    expect(p.times).toEqual([0.5, 1.5, 2]);
  });

  it('reads objects with a time key', () => {
    const p = parseCustom('[{"timestamp": 1}, {"timestamp": 2, "label": "x"}]', 's', 10);
    expect(p.times).toEqual([1, 2]);
    expect(p.field).toBe('timestamp');
  });

  it('reads an object holding a timestamp list', () => {
    const p = parseCustom('{"video": "a.mp4", "timestamps": [3, 1]}', 's', 10);
    expect(p.field).toBe('timestamps');
    expect(p.times).toEqual([1, 3]);
  });

  it('flags items it cannot read', () => {
    expect(statuses('[1, null, true, {"x": 1}, "a"]')).toEqual([
      'ok',
      'invalid',
      'invalid',
      'invalid',
      'invalid',
    ]);
  });

  it('finds the list under a time key even after a scalar one', () => {
    const p = parseCustom('{"time": "2026-11-30", "timestamps": [1, 2]}', 's', 10);
    expect(p.field).toBe('timestamps');
    expect(p.times).toEqual([1, 2]);
  });

  it('reports malformed JSON and objects with no list', () => {
    expect(parseCustom('[1, 2', 's', 10).error).toMatch(/Not valid JSON/);
    expect(parseCustom('{"a": 1}', 's', 10).error).toMatch(/no timestamp list/);
    expect(parseCustom('[1, 2', 's', 10).times).toEqual([]);
  });
});

describe('custom strategy', () => {
  it('ignores the budget', () => {
    const cfg = { raw: '1 2 3', unit: 's' as const, source: null };
    expect(customStrategy.sample({ duration: 10, budget: 2 }, cfg)).toEqual([1, 2, 3]);
  });
});

describe('positions and unit hints', () => {
  it('numbers by line when one per line, by item when several share a line', () => {
    expect(parseCustom('1\nx\n2', 's', 12).entries.map((e) => e.position)).toEqual([1, 2, 3]);
    const p = parseCustom('1 2\nx', 's', 12);
    expect(p.positionKind).toBe('item');
    expect(p.entries.map((e) => e.position)).toEqual([1, 2, 3]);
  });

  it('suggests milliseconds when most values only fit as milliseconds', () => {
    expect(parseCustom('500 7500 11000', 's', 12).warnings).toEqual([
      'Most values are past the end of the clip but would fit as milliseconds.',
    ]);
    expect(parseCustom('500 7500 11000', 'ms', 12).warnings).toEqual([]);
    expect(parseCustom('1 2 30', 's', 12).warnings).toEqual([]);
  });
});
