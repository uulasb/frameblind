import { isInsideEvent } from '../lib/coverage';
import type { StrategyId } from '../lib/sampling';

/** `label` names a lane, `short` fits beside a frame or in a table column. */
export const STRATEGY_META: Record<
  StrategyId,
  { label: string; short: string; noun: string; color: string }
> = {
  uniform: {
    label: 'Uniform',
    short: 'Uniform',
    noun: 'Uniform sampling',
    color: 'var(--color-uniform)',
  },
  random: {
    label: 'Seeded random',
    short: 'Random',
    noun: 'Seeded random sampling',
    color: 'var(--color-random)',
  },
  rate: {
    label: 'Fixed rate',
    short: 'Rate',
    noun: 'Fixed-rate sampling',
    color: 'var(--color-rate)',
  },
  custom: {
    label: 'Custom',
    short: 'Custom',
    noun: 'Custom timestamps',
    color: 'var(--color-custom)',
  },
};

/** Choices for a strategy switch: full names while they fit, short ones beyond two. */
export const strategyOptions = (ids: readonly StrategyId[]) =>
  ids.map((id) => ({
    value: id,
    label: ids.length > 2 ? STRATEGY_META[id].short : STRATEGY_META[id].label,
  }));

export const inEvent = (time: number, event: { start: number; end: number } | null) =>
  isInsideEvent(time, event);
