import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clampView,
  fitView,
  minSpanFor,
  mixViews,
  panBy,
  reveal,
  viewOfRange,
  zoomAbout,
  type TimeView,
} from '../lib/timeView';

const EASE_MS = 220;
const SETTLE_MS = 140;
const easeOut = (p: number) => 1 - Math.pow(1 - p, 3);

export interface TimelineView {
  view: TimeView;
  minSpan: number;
  /** True while the view itself is changing, so content can follow it without easing of its own. */
  moving: boolean;
  /** The latest view, including one not rendered yet. Read this inside event handlers. */
  current: () => TimeView;
  /** Where the view will be once any eased jump lands. Anchor discrete steps on this. */
  target: () => TimeView;
  /** Direct manipulation (wheel, pinch, dragging the lens): applied on the next frame, no easing. */
  set: (next: TimeView) => void;
  /** A discrete jump (buttons, keys, fit, zoom to event): eased, or instant under reduced motion. */
  go: (next: TimeView) => void;
  zoom: (factor: number, anchor: number, eased?: boolean) => void;
  pan: (seconds: number, eased?: boolean) => void;
  fit: () => void;
  frame: (from: number, to: number) => void;
  /** Brings a timestamp into view with the smallest shift. */
  show: (t: number, eased?: boolean) => void;
}

/** Owns the timeline's visible range. Nothing here touches sample or event timestamps. */
export function useTimelineView(duration: number, framePeriod: number | null): TimelineView {
  const minSpan = minSpanFor(duration, framePeriod);
  const [view, setView] = useState<TimeView>(() => fitView(duration));
  const [moving, setMoving] = useState(false);
  const latest = useRef(view);
  /** Where an eased jump is heading. Repeated presses build on this, not on the view mid-flight. */
  const goal = useRef<TimeView | null>(null);
  const frame = useRef(0);
  const tween = useRef(0);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const touch = useCallback(() => {
    setMoving(true);
    clearTimeout(settle.current);
    settle.current = setTimeout(() => setMoving(false), SETTLE_MS);
  }, []);

  const set = useCallback(
    (next: TimeView) => {
      cancelAnimationFrame(tween.current);
      goal.current = null;
      latest.current = clampView(next, duration, minSpan);
      touch();
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => setView(latest.current));
    },
    [duration, minSpan, touch],
  );

  const go = useCallback(
    (next: TimeView) => {
      const to = clampView(next, duration, minSpan);
      const from = latest.current;
      cancelAnimationFrame(tween.current);
      cancelAnimationFrame(frame.current);
      if (
        window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
        (Math.abs(to.start - from.start) < 1e-9 && Math.abs(to.span - from.span) < 1e-9)
      ) {
        goal.current = null;
        latest.current = to;
        setView(to);
        return;
      }
      goal.current = to;
      const began = performance.now();
      const step = (now: number) => {
        const p = Math.min(1, (now - began) / EASE_MS);
        latest.current = mixViews(from, to, easeOut(p));
        touch();
        setView(latest.current);
        if (p < 1) tween.current = requestAnimationFrame(step);
        else goal.current = null;
      };
      tween.current = requestAnimationFrame(step);
    },
    [duration, minSpan, touch],
  );

  // A new clip starts fitted.
  useEffect(() => {
    cancelAnimationFrame(tween.current);
    cancelAnimationFrame(frame.current);
    goal.current = null;
    latest.current = fitView(duration);
    setView(latest.current);
  }, [duration]);

  useEffect(
    () => () => {
      cancelAnimationFrame(tween.current);
      cancelAnimationFrame(frame.current);
      clearTimeout(settle.current);
    },
    [],
  );

  return useMemo<TimelineView>(
    () => ({
      view,
      minSpan,
      moving,
      current: () => latest.current,
      target: () => goal.current ?? latest.current,
      set,
      go,
      zoom: (factor, anchor, eased = true) =>
        (eased ? go : set)(
          zoomAbout(goal.current ?? latest.current, factor, anchor, duration, minSpan),
        ),
      pan: (seconds, eased = false) =>
        (eased ? go : set)(panBy(goal.current ?? latest.current, seconds, duration, minSpan)),
      fit: () => go(fitView(duration)),
      frame: (from, to) => go(viewOfRange(from, to, duration, minSpan)),
      show: (t, eased = true) => {
        const next = reveal(latest.current, t, duration, minSpan);
        if (next !== latest.current) (eased ? go : set)(next);
      },
    }),
    [view, minSpan, moving, set, go, duration],
  );
}
