import type { StrategyId } from '../sampling';
import { laneIds, type LaneSamples } from '../sampling/lanes';
import {
  changeIntervals,
  changeThreshold,
  coarseLimit,
  coarseSpans,
  hasTimestampInside,
  isCoarse,
  temporalResolution,
  unmeasuredSpans,
  type ChangeInterval,
  type ChangeRow,
  type ChangeThreshold,
  type Span,
} from './track';

export interface FoundInterval extends ChangeInterval {
  /** Lanes with a requested timestamp inside the interval. */
  sampledBy: StrategyId[];
}

export interface ChangeSummary {
  threshold: ChangeThreshold;
  intervals: FoundInterval[];
  /** Parts of the clip with no measurement yet. Not the same as low change. */
  unmeasured: Span[];
  /** Comparisons longer than `coarseLimitSec`: measured, but too coarse to place a change. */
  coarse: Span[];
  coarseLimitSec: number | null;
  framesObserved: number;
  resolution: { medianSec: number | null; maxSec: number | null };
}

export function summarizeChange(
  rows: readonly ChangeRow[],
  duration: number,
  endedAt: number | null,
  samples: LaneSamples,
): ChangeSummary {
  const limit = coarseLimit(rows);
  const threshold = changeThreshold(rows.filter((r) => !isCoarse(r, limit)).map((r) => r.score));
  const lanes = laneIds(samples).map((id) => [id, samples[id]!.map((s) => s.time)] as const);
  return {
    threshold,
    intervals: changeIntervals(rows, threshold.value, limit).map((i) => ({
      ...i,
      sampledBy: lanes.filter(([, times]) => hasTimestampInside(times, i)).map(([id]) => id),
    })),
    unmeasured: unmeasuredSpans(rows, duration, endedAt, limit),
    coarse: coarseSpans(rows, limit),
    coarseLimitSec: Number.isFinite(limit) ? limit : null,
    framesObserved: rows.length > 0 ? rows.length + 1 : 0,
    resolution: temporalResolution(rows),
  };
}

/**
 * The curve drawn across `width` columns of the view: each column's highest score, or null
 * where no comparison reaches it. Coarse comparisons (wider than `limit`) are left to the
 * coarse spans and not drawn.
 */
export function curveColumns(
  rows: readonly ChangeRow[],
  start: number,
  span: number,
  width: number,
  limit = Infinity,
): (number | null)[] {
  const n = Math.max(0, Math.ceil(width));
  const out: (number | null)[] = new Array(n).fill(null);
  if (n === 0 || span <= 0) return out;
  const scale = width / span;
  for (const r of rows) {
    if (r.to < start || r.from > start + span || isCoarse(r, limit)) continue;
    const c0 = Math.max(0, Math.floor((r.from - start) * scale));
    const c1 = Math.min(n - 1, Math.max(c0, Math.ceil((r.to - start) * scale) - 1));
    for (let c = c0; c <= c1; c++) out[c] = Math.max(out[c] ?? 0, r.score);
  }
  return out;
}
