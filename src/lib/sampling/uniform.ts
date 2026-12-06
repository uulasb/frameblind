import { roundTime } from '../time';
import { isValidInput, type SamplingStrategy } from './types';

/**
 * Endpoint behaviour for uniform sampling of a clip of duration D with N samples:
 *
 * - `midpoint` (default): split [0, D] into N equal segments and take each
 *   segment's centre, t_i = (i + 0.5) * D / N. Neither 0 nor D is sampled.
 * - `inclusive`: t_i = i * D / (N - 1), so the first sample is 0 and the last
 *   is D (the browser shows the final frame when asked to seek to D).
 *   With N = 1 this yields [0].
 */
export type UniformEndpointMode = 'midpoint' | 'inclusive';

export interface UniformConfig {
  endpoints: UniformEndpointMode;
}

export const uniformStrategy: SamplingStrategy<UniformConfig> = {
  id: 'uniform',
  label: 'Uniform',
  summary: 'Evenly spaced timestamps across the clip.',
  defaultConfig: { endpoints: 'midpoint' },
  sample(input, config) {
    if (!isValidInput(input)) return [];
    const { duration, budget } = input;
    const times: number[] = [];
    for (let i = 0; i < budget; i++) {
      const t =
        config.endpoints === 'inclusive'
          ? budget === 1
            ? 0
            : (i * duration) / (budget - 1)
          : ((i + 0.5) * duration) / budget;
      times.push(roundTime(t));
    }
    return times;
  },
};
