import { customStrategy, type CustomConfig } from './custom';
import { randomStrategy, type RandomConfig } from './random';
import { rateStrategy, type RateConfig } from './rate';
import type { SamplingInput } from './types';
import { uniformStrategy, type UniformConfig } from './uniform';

export * from './types';
export * from './prng';
export * from './uniform';
export * from './random';
export * from './rate';
export * from './custom';

/** Registry of available strategies, in lane order. New strategies are added here. */
export const strategies = {
  uniform: uniformStrategy,
  random: randomStrategy,
  rate: rateStrategy,
  custom: customStrategy,
} as const;

export type StrategyId = keyof typeof strategies;
export const STRATEGY_IDS = Object.keys(strategies) as StrategyId[];

/** Every strategy's settings, keyed by strategy. */
export interface SamplingConfigs {
  uniform: UniformConfig;
  random: RandomConfig;
  rate: RateConfig;
  custom: CustomConfig;
}

export const defaultConfigs = (): SamplingConfigs => ({
  uniform: uniformStrategy.defaultConfig,
  random: randomStrategy.defaultConfig,
  rate: rateStrategy.defaultConfig,
  custom: customStrategy.defaultConfig,
});

/** The algorithm's timestamps for one strategy, before any sample is moved by hand. */
export function algorithmTimes(
  id: StrategyId,
  input: SamplingInput,
  configs: SamplingConfigs,
): number[] {
  switch (id) {
    case 'uniform':
      return uniformStrategy.sample(input, configs.uniform);
    case 'random':
      return randomStrategy.sample(input, configs.random);
    case 'rate':
      return rateStrategy.sample(input, configs.rate);
    case 'custom':
      return customStrategy.sample(input, configs.custom);
  }
}

/** Whether the frame budget changes this strategy's timestamps. */
export function usesBudget(id: StrategyId): boolean {
  return id !== 'custom';
}

/** Short words for how a strategy's timestamps were made, e.g. "seed 42" or "2 fps". */
export function describeConfig(id: StrategyId, configs: SamplingConfigs): string {
  switch (id) {
    case 'uniform':
      return configs.uniform.endpoints === 'midpoint'
        ? 'segment midpoints'
        : 'including 0 and the end';
    case 'random':
      return `seed ${configs.random.seed}`;
    case 'rate':
      return `${formatRate(configs.rate.fps)} fps${
        configs.rate.overCap === 'first' ? ', first frames when capped' : ', spread when capped'
      }`;
    case 'custom':
      return configs.custom.source ? `from ${configs.custom.source}` : 'pasted list';
  }
}

export function formatRate(fps: number): string {
  return Number.isFinite(fps) ? String(Number(fps.toFixed(3))) : '–';
}
