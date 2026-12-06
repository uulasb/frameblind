import { STRATEGY_IDS, type StrategyId } from './index';
import type { Sample } from './overrides';

/** The samples of the strategies on the timeline. A strategy with no lane has no entry. */
export type LaneSamples = Partial<Record<StrategyId, Sample[]>>;

/** Strategies with a lane, in lane order. */
export function laneIds(samples: LaneSamples): StrategyId[] {
  return STRATEGY_IDS.filter((id) => samples[id] !== undefined);
}

/** A lane's samples; empty when the strategy has no lane. */
export function laneOf(samples: LaneSamples, id: StrategyId): Sample[] {
  return samples[id] ?? [];
}
