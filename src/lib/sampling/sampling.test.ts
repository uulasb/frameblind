import { describe, expect, it } from 'vitest';
import { fnv1a, mulberry32, randomStrategy, resolveSeed, uniformStrategy } from './index';
import { resolveSamples } from './overrides';

const sorted = (xs: number[]) => xs.every((x, i) => i === 0 || xs[i - 1]! <= x);

describe('uniform sampling', () => {
  it('midpoint mode takes the centre of N equal segments', () => {
    expect(uniformStrategy.sample({ duration: 8, budget: 4 }, { endpoints: 'midpoint' })).toEqual([
      1, 3, 5, 7,
    ]);
  });

  it('midpoint mode never samples the endpoints', () => {
    for (let n = 1; n <= 32; n++) {
      const t = uniformStrategy.sample({ duration: 10, budget: n }, { endpoints: 'midpoint' });
      expect(t).toHaveLength(n);
      expect(t[0]).toBeGreaterThan(0);
      expect(t.at(-1)).toBeLessThan(10);
    }
  });

  it('inclusive mode samples both endpoints', () => {
    expect(uniformStrategy.sample({ duration: 9, budget: 4 }, { endpoints: 'inclusive' })).toEqual([
      0, 3, 6, 9,
    ]);
    expect(uniformStrategy.sample({ duration: 9, budget: 1 }, { endpoints: 'inclusive' })).toEqual([
      0,
    ]);
  });

  it('spaces samples evenly', () => {
    const t = uniformStrategy.sample({ duration: 12.5, budget: 8 }, { endpoints: 'midpoint' });
    for (let i = 1; i < t.length; i++) expect(t[i]! - t[i - 1]!).toBeCloseTo(12.5 / 8, 5);
  });

  it('rounds to microseconds', () => {
    const t = uniformStrategy.sample({ duration: 1, budget: 3 }, { endpoints: 'midpoint' });
    expect(t).toEqual([0.166667, 0.5, 0.833333]);
  });

  it('handles very short videos', () => {
    const t = uniformStrategy.sample({ duration: 0.04, budget: 32 }, { endpoints: 'midpoint' });
    expect(t).toHaveLength(32);
    expect(sorted(t)).toBe(true);
    expect(t.every((x) => x >= 0 && x <= 0.04)).toBe(true);
  });

  it('returns nothing for invalid input', () => {
    const cfg = uniformStrategy.defaultConfig;
    expect(uniformStrategy.sample({ duration: 0, budget: 8 }, cfg)).toEqual([]);
    expect(uniformStrategy.sample({ duration: NaN, budget: 8 }, cfg)).toEqual([]);
    expect(uniformStrategy.sample({ duration: Infinity, budget: 8 }, cfg)).toEqual([]);
    expect(uniformStrategy.sample({ duration: 10, budget: 0 }, cfg)).toEqual([]);
    expect(uniformStrategy.sample({ duration: 10, budget: 2.5 }, cfg)).toEqual([]);
  });
});

describe('seeded random sampling', () => {
  const input = { duration: 60, budget: 8 };

  it('is deterministic for the same seed and input', () => {
    expect(randomStrategy.sample(input, { seed: '42' })).toEqual(
      randomStrategy.sample(input, { seed: '42' }),
    );
  });

  it('produces pinned values (guards against accidental algorithm changes)', () => {
    expect(randomStrategy.sample({ duration: 10, budget: 4 }, { seed: '42' }))
      .toMatchInlineSnapshot(`
      [
        4.482906,
        6.011038,
        6.69734,
        8.524658,
      ]
    `);
  });

  it('differs across seeds', () => {
    expect(randomStrategy.sample(input, { seed: '1' })).not.toEqual(
      randomStrategy.sample(input, { seed: '2' }),
    );
  });

  it('is sorted and within [0, duration)', () => {
    for (const seed of ['0', '7', 'hello', '4294967295']) {
      const t = randomStrategy.sample({ duration: 3.2, budget: 32 }, { seed });
      expect(t).toHaveLength(32);
      expect(sorted(t)).toBe(true);
      expect(t.every((x) => x >= 0 && x <= 3.2)).toBe(true);
    }
  });

  it('scales with duration for a fixed seed', () => {
    const a = randomStrategy.sample({ duration: 10, budget: 5 }, { seed: '9' });
    const b = randomStrategy.sample({ duration: 20, budget: 5 }, { seed: '9' });
    a.forEach((t, i) => expect(b[i]).toBeCloseTo(t * 2, 5));
  });

  it('returns nothing for invalid input', () => {
    expect(randomStrategy.sample({ duration: -1, budget: 8 }, { seed: '1' })).toEqual([]);
  });
});

describe('seed handling', () => {
  it('uses decimal uint32 seeds as-is', () => {
    expect(resolveSeed('42')).toBe(42);
    expect(resolveSeed(42)).toBe(42);
    expect(resolveSeed(' 4294967295 ')).toBe(4294967295);
  });

  it('reads leading zeros as part of the number, however many there are', () => {
    expect(resolveSeed('007')).toBe(7);
    expect(resolveSeed('00000000000042')).toBe(42);
    expect(resolveSeed('0000000000000')).toBe(0);
    expect(resolveSeed('000004294967295')).toBe(4294967295);
    // Above the 32-bit range the text is hashed as typed, zeros included.
    expect(resolveSeed('000004294967296')).toBe(fnv1a('000004294967296'));
    const a = randomStrategy.sample({ duration: 60, budget: 8 }, { seed: '00000000000042' });
    expect(a).toEqual(randomStrategy.sample({ duration: 60, budget: 8 }, { seed: '42' }));
  });

  it('hashes everything else', () => {
    expect(resolveSeed('4294967296')).toBe(fnv1a('4294967296'));
    expect(resolveSeed('run-a')).toBe(fnv1a('run-a'));
    expect(resolveSeed('')).toBe(fnv1a(''));
    expect(resolveSeed('-3')).toBe(fnv1a('-3'));
  });

  it('mulberry32 stays in [0, 1)', () => {
    const next = mulberry32(123);
    for (let i = 0; i < 1000; i++) {
      const v = next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('manual overrides', () => {
  it('replaces a sample and keeps chronological order', () => {
    const samples = resolveSamples([1, 3, 5, 7], [{ baseIndex: 0, time: 6 }]);
    expect(samples.map((s) => s.time)).toEqual([3, 5, 6, 7]);
    expect(samples.map((s) => s.index)).toEqual([0, 1, 2, 3]);
    const moved = samples.find((s) => s.baseIndex === 0)!;
    expect(moved).toMatchObject({ manual: true, algorithmTime: 1, index: 2 });
    expect(samples.filter((s) => s.manual)).toHaveLength(1);
  });

  it('is the identity without overrides', () => {
    expect(resolveSamples([1, 2]).map((s) => [s.time, s.manual])).toEqual([
      [1, false],
      [2, false],
    ]);
  });
});
