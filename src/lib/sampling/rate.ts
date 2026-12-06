import { roundTime } from '../time';
import { isValidInput, type SamplingInput, type SamplingStrategy } from './types';

/**
 * What happens when the rate asks for more frames than the budget allows.
 * `spread`: keep `budget` points of the rate grid, evenly spread over the whole grid.
 * `first`: keep the first `budget` points of the grid; the rest of the clip is not sampled.
 */
export type RateOverCap = 'spread' | 'first';

export interface RateConfig {
  /** Requested sampling rate in frames per second. */
  fps: number;
  overCap: RateOverCap;
}

export const MIN_RATE = 0.01;
export const MAX_RATE = 60;

export function isValidRate(fps: number): boolean {
  return Number.isFinite(fps) && fps >= MIN_RATE && fps <= MAX_RATE;
}

/** How a rate and a frame cap turn into timestamps for one clip. */
export interface RatePlan {
  /** Points of the uncapped grid `i / fps` that fall in `[0, duration)`. */
  gridCount: number;
  /** Timestamps actually used: `min(gridCount, cap)`. */
  used: number;
  capped: boolean;
  /** Indices into the uncapped grid, chronological. */
  gridIndices: number[];
}

/**
 * Grid points `i / fps` with `0 <= i / fps < duration`, like `np.arange(0, duration, 1 / fps)`.
 * The small tolerance keeps `duration * fps` that is an integer up to float error from adding a
 * point exactly at the end.
 */
export function rateGridCount(duration: number, fps: number): number {
  if (!(duration > 0) || !isValidRate(fps)) return 0;
  return Math.max(1, Math.ceil(duration * fps - 1e-9));
}

export function planRate(input: SamplingInput, config: RateConfig): RatePlan {
  const gridCount = isValidInput(input) ? rateGridCount(input.duration, config.fps) : 0;
  const cap = input.budget;
  if (gridCount <= cap) {
    return { gridCount, used: gridCount, capped: false, gridIndices: range(gridCount) };
  }
  const gridIndices =
    config.overCap === 'first'
      ? range(cap)
      : cap === 1
        ? [0]
        : range(cap).map((k) => Math.round((k * (gridCount - 1)) / (cap - 1)));
  return { gridCount, used: cap, capped: true, gridIndices };
}

function range(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i);
}

export const rateStrategy: SamplingStrategy<RateConfig> = {
  id: 'rate',
  label: 'Fixed rate',
  summary: 'A fixed number of frames per second from the start, capped at the frame budget.',
  defaultConfig: { fps: 1, overCap: 'spread' },
  sample(input, config) {
    return planRate(input, config).gridIndices.map((i) => roundTime(i / config.fps));
  },
};
