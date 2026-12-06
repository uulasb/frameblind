import { roundTime } from '../time';
import { mulberry32, resolveSeed } from './prng';
import { isValidInput, type SamplingStrategy } from './types';

export interface RandomConfig {
  /** Raw user input; resolved to a uint32 with `resolveSeed`. */
  seed: string;
}

/**
 * Seeded random sampling: N independent draws from a continuous uniform
 * distribution over [0, D), using mulberry32 seeded with the resolved seed,
 * then sorted chronologically. Draws are independent, so samples can cluster;
 * no minimum spacing is enforced.
 */
export const randomStrategy: SamplingStrategy<RandomConfig> = {
  id: 'random',
  label: 'Seeded random',
  summary: 'Independent uniform draws over the clip, reproducible from a seed.',
  defaultConfig: { seed: '42' },
  sample(input, config) {
    if (!isValidInput(input)) return [];
    const next = mulberry32(resolveSeed(config.seed));
    const times: number[] = [];
    for (let i = 0; i < input.budget; i++) times.push(roundTime(next() * input.duration));
    return times.sort((a, b) => a - b);
  },
};
