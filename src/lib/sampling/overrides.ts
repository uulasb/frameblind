import { roundTime } from '../time';

/** A manual replacement of one algorithmic sample (identified by its index in the algorithm's output). */
export interface Override {
  baseIndex: number;
  time: number;
}

export interface Sample {
  /** Position in chronological order after overrides are applied. */
  index: number;
  /** Requested timestamp in seconds. */
  time: number;
  /** Index in the strategy's original output. */
  baseIndex: number;
  /** True when the timestamp was replaced by hand. */
  manual: boolean;
  /** The timestamp the algorithm produced. */
  algorithmTime: number;
}

/** Applies manual overrides to a strategy's output and re-sorts chronologically. */
export function resolveSamples(
  base: readonly number[],
  overrides: readonly Override[] = [],
): Sample[] {
  const byIndex = new Map(overrides.map((o) => [o.baseIndex, o.time]));
  return base
    .map((t, baseIndex) => {
      const replaced = byIndex.get(baseIndex);
      return {
        index: 0,
        time: replaced === undefined ? t : roundTime(replaced),
        baseIndex,
        manual: replaced !== undefined,
        algorithmTime: t,
      };
    })
    .sort((a, b) => a.time - b.time || a.baseIndex - b.baseIndex)
    .map((s, index) => ({ ...s, index }));
}
