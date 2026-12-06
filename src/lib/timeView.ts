import { clamp } from './time';

/**
 * The stretch of the clip the timeline is showing, in seconds.
 *
 * The time axis is always linear: a timestamp `t` sits at
 * `(t - start) / span` of the track's width. Zooming and panning change
 * `start` and `span` and nothing else. Sample timestamps, event annotations
 * and every calculation made from them never pass through the view.
 */
export interface TimeView {
  start: number;
  span: number;
}

export const fitView = (duration: number): TimeView => ({ start: 0, span: Math.max(duration, 0) });

/** Shortest span worth showing: about a dozen frames, and never more than the clip. */
export function minSpanFor(duration: number, framePeriod: number | null): number {
  const floor = Math.max(0.25, 12 * (framePeriod ?? 1 / 30));
  return Math.min(Math.max(duration, 0), floor);
}

/** Keeps the view inside the clip and between the shortest span and the whole clip. */
export function clampView(view: TimeView, duration: number, minSpan: number): TimeView {
  const span = clamp(view.span, Math.min(minSpan, duration), duration);
  return { span, start: clamp(view.start, 0, Math.max(0, duration - span)) };
}

/** Position of `t` across the track, 0 at its left edge and 1 at its right. Not clamped. */
export const fractionOf = (view: TimeView, t: number) =>
  view.span > 0 ? (t - view.start) / view.span : 0;

/** The timestamp at a fraction of the track's width. */
export const timeAtFraction = (view: TimeView, fraction: number) =>
  view.start + fraction * view.span;

/**
 * Zooms by `factor` (above 1 zooms in) while the timestamp `anchor` stays at
 * the same place on screen, as far as the clip's ends allow.
 */
export function zoomAbout(
  view: TimeView,
  factor: number,
  anchor: number,
  duration: number,
  minSpan: number,
): TimeView {
  const span = clamp(view.span / factor, Math.min(minSpan, duration), duration);
  const at = fractionOf(view, anchor);
  return clampView({ span, start: anchor - at * span }, duration, minSpan);
}

export const panBy = (view: TimeView, seconds: number, duration: number, minSpan: number) =>
  clampView({ ...view, start: view.start + seconds }, duration, minSpan);

/** Frames an interval with context either side, so it takes about `share` of the track. */
export function viewOfRange(
  from: number,
  to: number,
  duration: number,
  minSpan: number,
  share = 0.25,
): TimeView {
  const length = Math.max(0, to - from);
  const span = Math.max(minSpan, length / share);
  return clampView({ span, start: (from + to) / 2 - span / 2 }, duration, minSpan);
}

/**
 * Shifts the view the least amount needed to bring `t` inside it, leaving
 * `margin` (a fraction of the span) between `t` and the nearer edge.
 */
export function reveal(
  view: TimeView,
  t: number,
  duration: number,
  minSpan: number,
  margin = 0.08,
): TimeView {
  const pad = view.span * margin;
  if (t < view.start + pad) return clampView({ ...view, start: t - pad }, duration, minSpan);
  if (t > view.start + view.span - pad)
    return clampView({ ...view, start: t + pad - view.span }, duration, minSpan);
  return view;
}

/**
 * A view between two others. Span moves geometrically, so each step looks
 * like the same amount of zoom, and start follows span linearly, which keeps
 * any timestamp that sits at the same place in both views fixed in between.
 */
export function mixViews(from: TimeView, to: TimeView, progress: number): TimeView {
  if (progress >= 1) return to;
  if (Math.abs(to.span - from.span) < 1e-9 || from.span <= 0 || to.span <= 0) {
    return { span: to.span, start: from.start + (to.start - from.start) * progress };
  }
  const span = from.span * Math.pow(to.span / from.span, progress);
  const along = (span - from.span) / (to.span - from.span);
  return { span, start: from.start + (to.start - from.start) * along };
}

/** Labelled tick spacing in seconds, with how many subdivisions sit between two labels. */
const STEPS: [number, number][] = [
  [0.01, 5],
  [0.02, 4],
  [0.05, 5],
  [0.1, 5],
  [0.25, 5],
  [0.5, 5],
  [1, 5],
  [2, 4],
  [5, 5],
  [10, 5],
  [15, 3],
  [30, 3],
  [60, 4],
  [120, 4],
  [300, 5],
  [600, 5],
  [900, 3],
  [1800, 3],
  [3600, 4],
  [7200, 4],
];

export interface RulerTicks {
  /** Seconds between labelled ticks. */
  step: number;
  /** Decimals needed to tell neighbouring labels apart. */
  decimals: number;
  /** Labelled ticks inside the view. */
  major: number[];
  /** Unlabelled subdivisions inside the view. */
  minor: number[];
}

/** Ruler ticks for the visible span, at round timestamps, with at most `maxLabels` labels. */
export function rulerTicks(view: TimeView, maxLabels: number): RulerTicks {
  const most = Math.max(2, maxLabels);
  const [step, divisions] =
    STEPS.find(([seconds]) => view.span / seconds <= most) ?? STEPS[STEPS.length - 1]!;
  const sub = step / divisions;
  const end = view.start + view.span;
  const major: number[] = [];
  const minor: number[] = [];
  // Index from zero rather than accumulating, so ticks land on exact multiples.
  for (let i = Math.ceil((view.start - 1e-9) / sub); i * sub <= end + 1e-9; i++) {
    const t = Math.round(i * sub * 1e6) / 1e6 + 0; // + 0 turns -0 into 0
    (i % divisions === 0 ? major : minor).push(t);
  }
  // Enough decimals to print the step itself exactly: 0.5 needs one, 0.25 needs two.
  const decimals = step >= 1 ? 0 : Math.abs(step * 10 - Math.round(step * 10)) < 1e-9 ? 1 : 2;
  return { step, decimals, major, minor };
}
