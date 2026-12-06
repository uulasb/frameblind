import { laneIds, laneOf, type LaneSamples } from '../lib/sampling/lanes';
import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import type { TimelineView } from '../hooks/useTimelineView';
import type { EventInterval } from '../lib/coverage';
import { clamp, formatTime } from '../lib/time';
import { STRATEGY_META } from './strategyMeta';

interface Props {
  tv: TimelineView;
  duration: number;
  time: number;
  samples: LaneSamples;
  event: EventInterval | null;
}

type Drag = { kind: 'pan'; offset: number } | { kind: 'start' } | { kind: 'end' };

/**
 * The whole clip at a glance, with a lens over the part the lanes are showing.
 * Drag the lens to move along the clip, drag its edges to zoom, double-click to fit.
 */
export function Overview({ tv, duration, time, samples, event }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const { view, minSpan } = tv;
  const pct = (t: number) => `${clamp(t / duration, 0, 1) * 100}%`;
  const end = view.start + view.span;
  const ids = laneIds(samples);

  const timeUnder = (clientX: number) => {
    const rect = ref.current!.getBoundingClientRect();
    return clamp((clientX - rect.left) / rect.width, 0, 1) * duration;
  };
  const begin = (e: PointerEvent, d: Drag) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    drag.current = d;
    ref.current!.setPointerCapture(e.pointerId);
  };
  const move = (clientX: number) => {
    const d = drag.current;
    if (!d) return;
    const t = timeUnder(clientX);
    const now = tv.current();
    const last = now.start + now.span;
    if (d.kind === 'pan') tv.set({ ...now, start: t - d.offset });
    else if (d.kind === 'start') {
      const start = Math.min(t, last - minSpan);
      tv.set({ start, span: last - start });
    } else {
      tv.set({ start: now.start, span: Math.max(minSpan, t - now.start) });
    }
  };

  const onKey = (e: KeyboardEvent) => {
    const step = view.span * (e.shiftKey ? 0.5 : 0.1);
    const centre = view.start + view.span / 2;
    if (e.key === 'ArrowLeft') tv.pan(-step, true);
    else if (e.key === 'ArrowRight') tv.pan(step, true);
    else if (e.key === 'ArrowUp') tv.zoom(Math.SQRT2, centre);
    else if (e.key === 'ArrowDown') tv.zoom(Math.SQRT1_2, centre);
    else if (e.key === 'Home') tv.go({ ...view, start: 0 });
    else if (e.key === 'End') tv.go({ ...view, start: duration });
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={ref}
      data-testid="overview"
      className="relative h-5 min-w-[min(100%,260px)] flex-1 cursor-pointer touch-none overflow-x-clip rounded-[4px] bg-film"
      onPointerDown={(e) => {
        // A press outside the lens centres it there and keeps hold of it.
        const now = tv.current();
        tv.set({ ...now, start: timeUnder(e.clientX) - now.span / 2 });
        begin(e, { kind: 'pan', offset: now.span / 2 });
      }}
      onPointerMove={(e) => move(e.clientX)}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={() => tv.fit()}
    >
      {ids.map((id, row) =>
        laneOf(samples, id).map((s) => (
          <span
            key={`${id}-${s.baseIndex}`}
            className="pointer-events-none absolute w-px opacity-80"
            style={{
              left: pct(s.time),
              top: row === 0 ? 3 : 11,
              height: 6,
              background: STRATEGY_META[id].color,
            }}
          />
        )),
      )}
      {event && (
        <span
          className="pointer-events-none absolute inset-y-0 bg-event/45"
          style={{
            left: pct(event.start),
            width: `max(2px, ${((event.end - event.start) / duration) * 100}%)`,
          }}
        />
      )}
      <span
        className="pointer-events-none absolute inset-y-0 -ml-px w-0.5 bg-fg"
        style={{ left: pct(time) }}
      />
      {/* Everything outside the lens is dimmed: it is not on the lanes right now. */}
      <span
        className="pointer-events-none absolute inset-y-0 left-0 bg-bg/70"
        style={{ width: pct(view.start) }}
      />
      <span
        className="pointer-events-none absolute inset-y-0 right-0 bg-bg/70"
        style={{ left: pct(end) }}
      />
      <div
        role="slider"
        tabIndex={0}
        aria-label="Visible range"
        aria-valuemin={0}
        aria-valuemax={Number(duration.toFixed(3))}
        aria-valuenow={Number(view.start.toFixed(3))}
        aria-valuetext={`${formatTime(view.start)} to ${formatTime(end)}. Arrow left and right move along the clip, up and down zoom.`}
        onKeyDown={onKey}
        onPointerDown={(e) =>
          begin(e, { kind: 'pan', offset: timeUnder(e.clientX) - tv.current().start })
        }
        data-testid="overview-lens"
        className="absolute inset-y-0 min-w-2 cursor-grab rounded-[4px] active:cursor-grabbing"
        style={{
          left: pct(view.start),
          width: `${(view.span / duration) * 100}%`,
          boxShadow: 'inset 0 0 0 1.5px var(--color-fg)',
        }}
      >
        {(['start', 'end'] as const).map((edge) => (
          <span
            key={edge}
            onPointerDown={(e) => begin(e, { kind: edge })}
            className={`absolute inset-y-0 w-2.5 cursor-ew-resize ${
              edge === 'start' ? '-left-1' : '-right-1'
            }`}
          />
        ))}
      </div>
    </div>
  );
}
