import { describe, expect, it } from 'vitest';
import { eventCoverage } from './coverage';
import { randomStrategy, uniformStrategy } from './sampling';

// The bundled sample (scripts/make-fixture.sh): 12 s at 30 fps, frames 219-230 red, so the
// flash is on screen for [7.300, 7.700). The opening preset marks it as 7.300-7.700.
const DURATION = 12;
const FPS = 30;
const RED = { first: 219, last: 230 };
const PRESET = { start: 7.3, end: 7.7 };

/** Frame on screen at time t: frame n is shown for [n / FPS, (n + 1) / FPS). */
const frameAt = (t: number) => Math.floor(t * FPS + 1e-9);
const isRed = (t: number) => frameAt(t) >= RED.first && frameAt(t) <= RED.last;

const configs = Array.from({ length: 31 }, (_, i) => i + 2).flatMap((budget) => [
  {
    name: `uniform midpoints, ${budget}`,
    times: uniformStrategy.sample({ duration: DURATION, budget }, { endpoints: 'midpoint' }),
  },
  {
    name: `uniform inclusive, ${budget}`,
    times: uniformStrategy.sample({ duration: DURATION, budget }, { endpoints: 'inclusive' }),
  },
  {
    name: `seeded random 42, ${budget}`,
    times: randomStrategy.sample({ duration: DURATION, budget }, { seed: '42' }),
  },
]);

describe('bundled sample clip', () => {
  it('counts a sample inside the preset event exactly when its frame is red', () => {
    for (const { name, times } of configs) {
      const inside = eventCoverage(times, PRESET)!.insideIndices;
      const red = times.flatMap((t, i) => (isRed(t) ? [i] : []));
      expect(inside, name).toEqual(red);
    }
  });

  it('keeps the budget-7 midpoint just after the flash outside the event', () => {
    const times = uniformStrategy.sample(
      { duration: DURATION, budget: 7 },
      { endpoints: 'midpoint' },
    );
    expect(times[4]).toBeCloseTo(7.714286, 6);
    expect(frameAt(times[4]!)).toBe(RED.last + 1);
    expect(eventCoverage(times, PRESET)!.hasTimestampInside).toBe(false);
  });

  it('keeps the default demonstration: 8 midpoints miss, seed 42 hits once', () => {
    const uniform = uniformStrategy.sample(
      { duration: DURATION, budget: 8 },
      { endpoints: 'midpoint' },
    );
    const random = randomStrategy.sample({ duration: DURATION, budget: 8 }, { seed: '42' });
    expect(eventCoverage(uniform, PRESET)!.insideCount).toBe(0);
    expect(eventCoverage(random, PRESET)!.insideIndices).toEqual([5]);
    expect(random[5]).toBeCloseTo(7.497, 3);
  });
});
