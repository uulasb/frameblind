/**
 * The picture change track: how much the picture changes from one decoded frame to the next.
 * Image-level measurements only. A high score says pixels changed, not what changed or whether
 * it matters to any model.
 */

/** Frames are compared at this size, which keeps noise and cost low and motion visible. */
export const CHANGE_WIDTH = 96;
export const CHANGE_HEIGHT = 54;

/** Defaults for the threshold: robust deviations above the median, and a floor. */
export const THRESHOLD_K = 6;
export const THRESHOLD_FLOOR = 0.02;

/**
 * A comparison spanning more than this many median frame gaps, and at least COARSE_MIN_SEC,
 * stepped over frames the browser never presented to the scan (it dropped them, or was still
 * warming up). Its score says the picture changed somewhere in a long stretch, not where.
 */
export const COARSE_FACTOR = 4;
export const COARSE_MIN_SEC = 0.25;

/** One comparison: the frame presented at `from` against the next one measured, at `to`. */
export interface ChangeRow {
  from: number;
  to: number;
  /** Mean absolute luma difference, 0 (identical) to 1 (black to white everywhere). */
  score: number;
}

export interface Span {
  start: number;
  end: number;
}

export interface ChangeInterval extends Span {
  /** The highest score inside the interval. */
  peak: number;
}

export interface ChangeThreshold {
  median: number;
  /** Median absolute deviation of the scores from their median. */
  deviation: number;
  k: number;
  floor: number;
  /** max(floor, median + k · 1.4826 · deviation). */
  value: number;
}

/** Rec. 601 luma of an RGBA picture, one value per pixel in 0..255. */
export function lumaOf(rgba: ArrayLike<number>): Float32Array {
  const out = new Float32Array(Math.floor(rgba.length / 4));
  for (let i = 0, p = 0; p < out.length; i += 4, p++) {
    out[p] = 0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!;
  }
  return out;
}

/** Mean absolute difference of two luma pictures of the same size, scaled to 0..1. */
export function meanAbsDiff(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / n / 255;
}

function median(sorted: readonly number[]): number {
  if (sorted.length === 0) return 0;
  const m = sorted.length >> 1;
  return sorted.length % 2 ? sorted[m]! : (sorted[m - 1]! + sorted[m]!) / 2;
}

/** A threshold from the clip's own scores, so it adapts to how much the footage moves. */
export function changeThreshold(
  scores: readonly number[],
  k = THRESHOLD_K,
  floor = THRESHOLD_FLOOR,
): ChangeThreshold {
  const sorted = [...scores].sort((a, b) => a - b);
  const med = median(sorted);
  const deviation = median(scores.map((s) => Math.abs(s - med)).sort((a, b) => a - b));
  return { median: med, deviation, k, floor, value: Math.max(floor, med + k * 1.4826 * deviation) };
}

/** The gap above which a comparison is coarse, or Infinity before there are comparisons. */
export function coarseLimit(rows: readonly ChangeRow[]): number {
  const { medianSec } = temporalResolution(rows);
  return medianSec === null ? Infinity : Math.max(COARSE_MIN_SEC, COARSE_FACTOR * medianSec);
}

export const isCoarse = (r: ChangeRow, limit: number) => r.to - r.from > limit + 1e-9;

/** Stretches measured only by coarse comparisons, merged where they follow each other. */
export function coarseSpans(rows: readonly ChangeRow[], limit: number): Span[] {
  const out: Span[] = [];
  for (const r of rows) {
    if (!isCoarse(r, limit)) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(r.from - last.end) <= 1e-6) last.end = r.to;
    else out.push({ start: r.from, end: r.to });
  }
  return out;
}

/**
 * Comparisons at or above the threshold; ones that follow each other merge into one interval.
 * Coarse comparisons are left out: they cannot place a change.
 */
export function changeIntervals(
  rows: readonly ChangeRow[],
  threshold: number,
  limit = Infinity,
): ChangeInterval[] {
  const out: ChangeInterval[] = [];
  let lastTo = Number.NaN;
  for (const r of rows) {
    if (r.score < threshold || isCoarse(r, limit)) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(r.from - lastTo) <= 1e-6) {
      last.end = r.to;
      last.peak = Math.max(last.peak, r.score);
    } else out.push({ start: r.from, end: r.to, peak: r.score });
    lastTo = r.to;
  }
  return out;
}

/** The stretches of the clip the comparisons cover: chains of rows that follow each other. */
export function measuredSpans(rows: readonly ChangeRow[]): Span[] {
  const out: Span[] = [];
  for (const r of [...rows].sort((a, b) => a.from - b.from)) {
    const last = out[out.length - 1];
    if (last && r.from <= last.end + 1e-6) last.end = Math.max(last.end, r.to);
    else out.push({ start: r.from, end: r.to });
  }
  return out;
}

/**
 * The parts of [0, duration] with no measurement, which are not the same as low change. Once the
 * scan reached the end, the tail after the last observed frame counts as measured only when it is
 * no longer than `tailSec`: a longer one means playback skipped the final frames.
 */
export function unmeasuredSpans(
  rows: readonly ChangeRow[],
  duration: number,
  endedAt: number | null = null,
  tailSec = Infinity,
): Span[] {
  const spans = measuredSpans(rows);
  if (endedAt !== null && spans.length) {
    const last = spans[spans.length - 1]!;
    if (last.end >= endedAt - 1e-6 && duration - last.end <= tailSec + 1e-9) last.end = duration;
  }
  const out: Span[] = [];
  let at = 0;
  for (const s of spans) {
    if (s.start > at + 1e-6) out.push({ start: at, end: Math.min(s.start, duration) });
    at = Math.max(at, s.end);
  }
  if (at < duration - 1e-6) out.push({ start: at, end: duration });
  return out;
}

/** Time between measured frames: what the track can resolve. */
export function temporalResolution(rows: readonly ChangeRow[]): {
  medianSec: number | null;
  maxSec: number | null;
} {
  if (rows.length === 0) return { medianSec: null, maxSec: null };
  const gaps = rows.map((r) => r.to - r.from).sort((a, b) => a - b);
  return { medianSec: median(gaps), maxSec: gaps[gaps.length - 1]! };
}

/** Whether any of `times` falls inside the interval, half-open like event coverage. */
export function hasTimestampInside(times: readonly number[], span: Span): boolean {
  return times.some((t) => t >= span.start && t < span.end);
}
