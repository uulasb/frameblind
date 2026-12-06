import { describe, expect, it } from 'vitest';
import { eventSummaries, findings } from './findings';
import { defaultConfigs, randomStrategy, uniformStrategy } from './sampling';
import { resolveSamples } from './sampling/overrides';

const event = { start: 7.3, end: 7.7 };
const setup = {
  ...defaultConfigs(),
  uniform: { endpoints: 'midpoint' as const },
  random: { seed: '42' },
};
const base = {
  uniform: uniformStrategy.sample({ duration: 12, budget: 8 }, setup.uniform),
  random: randomStrategy.sample({ duration: 12, budget: 8 }, setup.random),
};
const of = (id: 'uniform' | 'random', all: ReturnType<typeof findings>) =>
  all!.find((f) => f.id === id)!;

describe('findings', () => {
  it('states the algorithm alone when nothing was moved', () => {
    const all = findings(
      { uniform: resolveSamples(base.uniform), random: resolveSamples(base.random) },
      event,
      setup,
    );
    const u = of('uniform', all);
    expect(u.missed).toBe(true);
    expect(u.headline).toBe('Uniform: no sample inside');
    expect(u.detail).toBe(
      'None of 8 timestamps (segment midpoints) falls inside. Nearest is #5 at 0:06.750, 0.550 s away.',
    );
    expect(all!.map((f) => f.detail).join(' ')).not.toMatch(/by hand/);
  });

  it('says so when the sample inside the event was put there by hand', () => {
    const uniform = resolveSamples(base.uniform, [{ baseIndex: 4, time: 7.5 }]);
    const u = of(
      'uniform',
      findings({ uniform, random: resolveSamples(base.random) }, event, setup),
    );
    expect(u.missed).toBe(false);
    expect(u.headline).toBe('Uniform: 1 sample inside');
    expect(u.detail).toBe(
      '#5 at 0:07.500 (moved by hand) of 8 timestamps (segment midpoints, 1 moved by hand).',
    );
  });

  it('uses the moved position, not the algorithmic one, for a miss and its nearest sample', () => {
    // Seed 42 has a draw inside the event; moving it out makes the strategy miss.
    const hit = resolveSamples(base.random).find((s) => s.time >= 7.3 && s.time < 7.7)!;
    const random = resolveSamples(base.random, [{ baseIndex: hit.baseIndex, time: 7.25 }]);
    const r = of(
      'random',
      findings({ uniform: resolveSamples(base.uniform), random }, event, setup),
    );
    expect(r.missed).toBe(true);
    expect(r.detail).toMatch(/^None of 8 timestamps \(seed 42, 1 moved by hand\) falls inside\./);
    expect(r.detail).toMatch(/at 0:07\.250 \(moved by hand\), 0\.050 s away\.$/);
  });

  it('counts a sample moved to exactly the end as outside, and says it is on the end', () => {
    const uniform = resolveSamples(base.uniform, [{ baseIndex: 4, time: 7.7 }]);
    const u = of(
      'uniform',
      findings({ uniform, random: resolveSamples(base.random) }, event, setup),
    );
    expect(u.missed).toBe(true);
    expect(u.headline).toBe('Uniform: no sample inside');
    expect(u.detail).toBe(
      "None of 8 timestamps (segment midpoints, 1 moved by hand) falls inside. Nearest is #5 at 0:07.700 (moved by hand), on the event's end, which is excluded.",
    );
  });

  it('states nothing for an event with no duration', () => {
    const samples = { uniform: resolveSamples(base.uniform), random: resolveSamples(base.random) };
    expect(findings(samples, { start: 7.3, end: 7.3 }, setup)).toBeNull();
  });
});

describe('eventSummaries', () => {
  const samples = {
    uniform: resolveSamples(base.uniform),
    random: resolveSamples(base.random),
  };

  it('names the lanes that miss each event, in time order, with overlaps', () => {
    const all = eventSummaries(samples, [
      { id: 'b', label: 'Red flash', start: 7.3, end: 7.7 },
      { id: 'a', label: 'Wide', start: 7, end: 9 },
      { id: 'c', label: 'Empty', start: 4, end: 4 },
    ]);
    expect(all.map((e) => [e.label, e.hasDuration, e.missedBy, e.overlaps])).toEqual([
      ['Empty', false, [], []],
      ['Wide', true, [], ['Red flash']],
      ['Red flash', true, ['uniform'], ['Wide']],
    ]);
    expect(all[1]!.lanes).toBe(2);
  });

  it('leaves out a lane with no timestamps', () => {
    const [e] = eventSummaries({ ...samples, custom: [] }, [
      { id: 'a', label: 'A', start: 7.3, end: 7.7 },
    ]);
    expect(e!.lanes).toBe(2);
    expect(e!.empty).toEqual(['custom']);
  });
});
