import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { useSize } from '../../hooks/useSize';
import type { TimelineView } from '../../hooks/useTimelineView';
import { clamp } from '../../lib/time';
import { fractionOf, timeAtFraction } from '../../lib/timeView';
import type { Run } from '../../lib/xray/selection';

export const SEQ_RULER = 22;
export const SEQ_TILE = 48;

interface Props {
  /** The resized frame at target resolution. Patches are cut from it. */
  source: RefObject<HTMLCanvasElement | null>;
  /** Changes whenever `source` has been redrawn. */
  tick: number;
  cols: number;
  count: number;
  patchSize: number;
  /** The visible stretch of the sequence, in patch positions. */
  tv: TimelineView;
  runs: Run[];
  hover: number | null;
  onHover: (index: number | null) => void;
  /** Called with the two ends of a range while it is dragged or extended. */
  onRange: (anchor: number, head: number) => void;
  onClear: () => void;
  /** Lets the parent find the strip on screen for the unfold. */
  stripRef: RefObject<HTMLDivElement | null>;
}

const NICE = [1, 2, 5, 10, 20, 50, 100, 200, 500];

/**
 * The patches of one frame in reading order, as one line. Position is the only
 * axis: it zooms and pans exactly like the sampling timeline, and never wraps.
 */
export function SequenceStrip(props: Props) {
  const { source, tick, cols, count, patchSize: p, tv, runs, hover } = props;
  const [sizeRef, { width }] = useSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<number | null>(null);
  const ends = useRef<{ anchor: number; head: number } | null>(null);
  const view = tv.view;
  const perPatch = view.span > 0 ? width / view.span : 0;

  useEffect(() => {
    const canvas = canvasRef.current;
    const src = source.current;
    if (canvas && count < 1) {
      // No grid, so no sequence: an earlier grid's patches must not stay on show.
      canvas.getContext('2d')!.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    if (!canvas || !src || width <= 0 || count < 1 || view.span <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const height = SEQ_RULER + SEQ_TILE;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.imageSmoothingEnabled = false;
    const css = getComputedStyle(canvas);
    const color = (name: string) => css.getPropertyValue(name).trim();
    const x = (i: number) => fractionOf(view, i) * width;
    const first = Math.max(0, Math.floor(view.start));
    const last = Math.min(count - 1, Math.ceil(view.start + view.span));
    const rows = Math.ceil(count / cols);

    // Patches. Whole rows are drawn in one call until patches are wide enough to tell apart.
    if (perPatch < 4) {
      for (let r = Math.floor(first / cols); r <= Math.floor(last / cols) && r < rows; r++) {
        g.drawImage(src, 0, r * p, cols * p, p, x(r * cols), SEQ_RULER, cols * perPatch, SEQ_TILE);
      }
    } else {
      const gap = perPatch >= 8 ? 1 : 0;
      const w = Math.min(perPatch - gap, SEQ_TILE);
      for (let i = first; i <= last; i++) {
        const left = x(i) + (perPatch - gap - w) / 2;
        g.drawImage(
          src,
          (i % cols) * p,
          Math.floor(i / cols) * p,
          p,
          p,
          left,
          SEQ_RULER,
          w,
          SEQ_TILE,
        );
      }
    }

    // Everything outside the selection steps back; each run is outlined.
    if (runs.length > 0) {
      g.fillStyle = 'rgb(12 12 14 / 0.62)';
      let from = view.start;
      for (const run of [...runs, { start: count, length: 0 }]) {
        const a = Math.max(0, x(from));
        const b = Math.min(width, x(run.start));
        if (b > a) g.fillRect(a, SEQ_RULER, b - a, SEQ_TILE);
        from = run.start + run.length;
      }
      g.strokeStyle = color('--color-fg');
      g.lineWidth = 2;
      for (const run of runs) {
        const a = x(run.start);
        const w = Math.max(2, run.length * perPatch);
        if (a + w < 0 || a > width) continue;
        g.strokeRect(a + 1, SEQ_RULER + 1, w - 2, SEQ_TILE - 2);
      }
    }
    if (hover !== null) {
      g.strokeStyle = color('--color-fg');
      g.lineWidth = 1;
      g.strokeRect(x(hover) + 0.5, SEQ_RULER + 0.5, Math.max(1, perPatch - 1), SEQ_TILE - 1);
    }

    // Ruler: every row start is a tick; labels thin out as rows get narrow.
    g.font = `${css.fontStretch} 12px ${css.fontFamily}`;
    g.textBaseline = 'alphabetic';
    const rowWidth = cols * perPatch;
    const every = NICE.find((n) => n * rowWidth >= 86) ?? 1000;
    for (let r = Math.floor(first / cols); r <= Math.floor(last / cols) && r < rows; r++) {
      const left = x(r * cols);
      if (left < -1 || left > width) continue;
      const labelled = r % every === 0;
      g.fillStyle = color(labelled ? '--color-line-strong' : '--color-line');
      g.fillRect(Math.round(left), labelled ? 2 : SEQ_RULER - 6, 1, labelled ? SEQ_RULER - 2 : 6);
      // A row start also cuts through the strip, so rows stay countable when zoomed out.
      if (perPatch >= 1.5 && r > 0) {
        g.fillStyle = color('--color-film');
        g.fillRect(Math.round(left) - 1, SEQ_RULER, 1, SEQ_TILE);
      }
      if (labelled && left < width - 60) {
        g.fillStyle = color('--color-faint');
        const wide = every * rowWidth >= 150;
        g.fillText(wide ? `row ${r} · position ${r * cols}` : `row ${r}`, left + 5, 13);
      }
    }
    // Zoomed in far enough, every patch carries its position.
    if (perPatch >= 40) {
      g.fillStyle = color('--color-faint');
      g.textAlign = 'center';
      for (let i = first; i <= last; i++) {
        if (i % cols === 0) continue;
        g.fillText(String(i), x(i) + perPatch / 2, 13);
      }
      g.textAlign = 'start';
    }
  }, [source, tick, cols, count, p, view, width, perPatch, runs, hover]);

  // Ctrl or Cmd with the wheel zooms at the pointer; sideways scroll pans.
  const live = useRef(tv);
  live.current = tv;
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const tv = live.current;
      const rect = el.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.width : 1;
      const v = tv.current();
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const at = timeAtFraction(v, clamp((e.clientX - rect.left) / rect.width, 0, 1));
        tv.zoom(Math.exp(clamp(-e.deltaY * unit * 0.01, -0.7, 0.7)), at, false);
        return;
      }
      const sideways = e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX;
      if (Math.abs(sideways) <= Math.abs(e.shiftKey ? 0 : e.deltaY) || v.span >= count) return;
      e.preventDefault();
      tv.pan(((sideways * unit) / rect.width) * v.span);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [count]);

  const indexAt = (e: PointerEvent) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const at = timeAtFraction(tv.current(), clamp((e.clientX - rect.left) / rect.width, 0, 1));
    return clamp(Math.floor(at), 0, count - 1);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const step: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -cols,
      ArrowDown: cols,
    };
    if (e.key === 'Escape') {
      ends.current = null;
      props.onClear();
      return;
    }
    const from = ends.current ?? (runs[0] ? { anchor: runs[0].start, head: runs[0].start } : null);
    let head: number;
    if (e.key in step) head = from ? from.head + step[e.key]! : 0;
    else if (e.key === 'Home') head = 0;
    else if (e.key === 'End') head = count - 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    head = clamp(head, 0, count - 1);
    ends.current = { anchor: e.shiftKey && from ? from.anchor : head, head };
    props.onRange(ends.current.anchor, head);
    tv.show(head);
  };

  return (
    <div ref={sizeRef}>
      <div
        ref={props.stripRef}
        tabIndex={0}
        role="group"
        inert={count < 1}
        aria-label={
          count < 1
            ? 'Patch sequence, empty'
            : `Patch sequence, positions 0 to ${count - 1}. Arrow keys move one position, up and down move one row, Shift extends the selection, Escape clears it.`
        }
        onKeyDown={onKeyDown}
        className="relative overflow-hidden rounded-[var(--radius-ctl)] bg-film"
        style={{ height: SEQ_RULER + SEQ_TILE }}
        data-testid="xray-sequence"
        data-view-start={view.start}
        data-view-span={view.span}
      >
        <canvas
          ref={canvasRef}
          className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
          aria-hidden
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const i = indexAt(e);
            drag.current = i;
            ends.current = { anchor: i, head: i };
            props.onRange(i, i);
          }}
          onPointerMove={(e) => {
            const i = indexAt(e);
            if (drag.current === null) return props.onHover(i);
            ends.current = { anchor: drag.current, head: i };
            props.onRange(drag.current, i);
          }}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onPointerLeave={() => props.onHover(null)}
        />
      </div>
    </div>
  );
}
