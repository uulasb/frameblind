export interface SamplingInput {
  /** Video duration in seconds. */
  duration: number;
  /** Number of timestamps to produce. */
  budget: number;
}

/**
 * A sampling strategy is a pure function from (duration, budget, config) to
 * a chronologically sorted list of requested timestamps in seconds.
 * Strategies know nothing about the UI or about video decoding.
 */
export interface SamplingStrategy<Config> {
  id: string;
  label: string;
  summary: string;
  defaultConfig: Config;
  sample(input: SamplingInput, config: Config): number[];
}

export const MIN_BUDGET = 2;
export const MAX_BUDGET = 32;

export function isValidInput({ duration, budget }: SamplingInput): boolean {
  return Number.isFinite(duration) && duration > 0 && Number.isInteger(budget) && budget >= 1;
}
