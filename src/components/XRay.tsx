import { createPortal } from 'react-dom';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import type { CaptureState } from '../hooks/useCaptures';
import { useSize } from '../hooks/useSize';
import { useTimelineView } from '../hooks/useTimelineView';
import { fractionOf } from '../lib/timeView';
import { adapters } from '../lib/xray/adapters';
import { PADDING_PIXEL, type ResizeMode } from '../lib/xray/patchGeometry';
import {
  blockSourceRect,
  blocksOf,
  cellAtTarget,
  cellOf,
  clampSelection,
  countOf,
  indexOf,
  outlineOf,
  rangeSelection,
  rectSelection,
  rowProgress,
  runsOf,
  sourceIsKept,
  sourceToTarget,
  spansOf,
  targetToSource,
  type Cell,
  type PatchSelection,
} from '../lib/xray/selection';
import type { Action, XRayConfig } from '../state/store';
import { AlertIcon, CloseIcon, MinusIcon, PauseIcon, PlayIcon, PlusIcon } from './icons';
import { isTyping } from './pointer';
import { Caption } from './Stage';
import { Note, NumberField, Row, Segmented } from './ui';
import { TimeMap, type TimeMapProps } from './xray/TimeMap';
import { SEQ_RULER, SEQ_TILE, SequenceStrip } from './xray/SequenceStrip';

interface Props {
  config: XRayConfig;
  dispatch: (action: Action) => void;
  capture: CaptureState;
  /** What is being x-rayed, e.g. "Uniform #5". Null when no sample is selected. */
  subject: string | null;
  sourceWidth: number;
  sourceHeight: number;
  budget: number;
  /** Side-by-side layout. Below it the views stack. */
  wide: boolean;
  /** The view tab that shows this panel. */
  panel: { id: string; labelledBy: string };
  frames: TimeMapProps;
  /** The right-hand panel. Geometry controls and the selection readout render into it. */
  inspector: HTMLElement | null;
  /** Shares the picked frame with the sampling lane for the move between views. */
  transitionName?: string;
  /** False while another document is in front: window shortcuts are off. */
  active?: boolean;
}

const RESOLUTIONS = [224, 336, 384, 448, 512];
const PATCHES = [8, 14, 16, 32];
const GAP = 20;
const ZOOM_STEP = Math.SQRT2;
const MODE_TEXT: Record<ResizeMode, string> = {
  stretch: 'Width and height scale independently. The whole frame is kept and its shape changes.',
  cover: 'Scaled to fill the target, then centre-cropped. The hatched edges are discarded.',
  contain: 'Scaled to fit inside the target and padded. The hatched bands hold only padding.',
};
const DIM = 'rgb(12 12 14 / 0.62)';
const smooth = (p: number) => p * p * (3 - 2 * p);
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function XRay(props: Props) {
  const { config, dispatch, capture, subject, sourceWidth, sourceHeight, budget, wide } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const gridBox = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [areaRef, area] = useSize<HTMLDivElement>();
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [tick, setTick] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [storedSel, setSel] = useState<PatchSelection | null>(null);
  /** Progress of the unfold, 0 to 1. Null when it is not showing. */
  const [unfold, setUnfold] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const customId = useId();
  const hatchId = useId();
  const adapter = adapters.find((a) => a.id === config.adapterId) ?? adapters[0]!;
  const { targetWidth: tw, targetHeight: th, patchSize: p } = config;
  const g = useMemo(
    () => adapter.compute({ sourceWidth, sourceHeight, ...config }),
    [adapter, sourceWidth, sourceHeight, config],
  );
  const { cols, rows, patchCount: count } = g;
  // The selection is fitted to the grid as it is read, so no render sees one the grid cannot hold.
  const sel = useMemo(() => clampSelection(storedSel, cols, rows), [storedSel, cols, rows]);
  const url = capture.status === 'ok' ? capture.capture.url : null;
  // Until the frame is extracted and decoded there is no picture: say so in both panels,
  // instead of drawing a grid over black.
  const decoding = !!subject && (capture.status === 'pending' || (!!url && !image));
  const tv = useTimelineView(count, 1);
  const set = (patch: Partial<XRayConfig>) => dispatch({ type: 'xray', patch });
  const square = tw === th;

  useEffect(() => {
    setImage(null);
    if (!url) return;
    let alive = true;
    const img = new Image();
    img.onload = () => alive && setImage(img);
    img.src = url;
    return () => {
      alive = false;
    };
  }, [url]);

  // Render the simulated resize at the real target resolution. Every view cuts its patches from this.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !g.valid) return;
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = PADDING_PIXEL;
    ctx.fillRect(0, 0, tw, th);
    if (image) {
      const kx = image.naturalWidth / sourceWidth;
      const ky = image.naturalHeight / sourceHeight;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(
        image,
        g.sourceRect.x * kx,
        g.sourceRect.y * ky,
        g.sourceRect.width * kx,
        g.sourceRect.height * ky,
        g.destRect.x,
        g.destRect.y,
        g.destRect.width,
        g.destRect.height,
      );
    }
    setTick((t) => t + 1);
  }, [image, g, tw, th, sourceWidth, sourceHeight]);

  // A selection survives a change of frame, and is fitted to a grid that changed.
  useEffect(() => setSel((s) => clampSelection(s, cols, rows)), [cols, rows]);
  useEffect(() => {
    setUnfold(null);
    setPlaying(false);
  }, [cols, rows, tw, th]);

  const spans = useMemo(() => spansOf(sel, cols), [sel, cols]);
  const blocks = useMemo(() => blocksOf(spans), [spans]);
  const runs = useMemo(() => runsOf(spans, cols), [spans, cols]);
  const selected = countOf(spans);
  const hoverCell = hover !== null && hover < count ? cellOf(hover, cols) : null;

  // ---- Selecting on the two picture views ---------------------------------------------------
  const anchor = useRef<Cell | null>(null);
  const head = useRef<Cell | null>(null);
  const dragging = useRef(false);
  // A press or a hover must be on pixels a patch holds: discarded source pixels and the strip
  // outside the grid belong to none. A drag already under way follows the pointer to the nearest.
  const cellFromPointer = (
    e: PointerEvent,
    space: 'source' | 'target',
    nearest: boolean,
  ): Cell | null => {
    const rect = e.currentTarget.getBoundingClientRect();
    const fx = (e.clientX - rect.left) / rect.width;
    const fy = (e.clientY - rect.top) / rect.height;
    if (space === 'target') return cellAtTarget(g, p, fx * tw, fy * th, nearest);
    const x = fx * sourceWidth;
    const y = fy * sourceHeight;
    if (!nearest && !sourceIsKept(g, x, y)) return null;
    const t = sourceToTarget(g, x, y);
    return cellAtTarget(g, p, t.x, t.y, nearest);
  };
  const pick = (space: 'source' | 'target') => ({
    onPointerDown: (e: PointerEvent) => {
      const cell = cellFromPointer(e, space, false);
      if (e.button !== 0 || !cell) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragging.current = true;
      anchor.current = head.current = cell;
      setSel(rectSelection(cell, cell));
    },
    onPointerMove: (e: PointerEvent) => {
      const cell = cellFromPointer(e, space, dragging.current);
      if (!dragging.current) return setHover(cell ? indexOf(cell, cols) : null);
      if (!cell) return;
      head.current = cell;
      setSel(rectSelection(anchor.current!, cell));
    },
    onPointerUp: () => (dragging.current = false),
    onPointerCancel: () => (dragging.current = false),
    onPointerLeave: () => setHover(null),
  });
  const onGridKey = (e: KeyboardEvent) => {
    const d: Record<string, [number, number]> = {
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
    };
    if (e.key === 'Escape') return setSel(null);
    const delta = d[e.key];
    if (!delta || !count) return;
    e.preventDefault();
    e.stopPropagation();
    const from = head.current && sel ? head.current : null;
    const next = from
      ? {
          row: Math.min(rows - 1, Math.max(0, from.row + delta[0])),
          col: Math.min(cols - 1, Math.max(0, from.col + delta[1])),
        }
      : { row: 0, col: 0 };
    head.current = next;
    if (!e.shiftKey || !anchor.current || !from) anchor.current = next;
    setSel(rectSelection(anchor.current, next));
  };

  // ---- Sequence zoom ------------------------------------------------------------------------
  const magnification = tv.view.span > 0 ? count / tv.view.span : 1;
  const zoomed = tv.view.span < count - 1e-9;
  const centre = () => {
    const v = tv.target();
    return v.start + v.span / 2;
  };
  const zoomToSelection = () => {
    const first = runs[0];
    const last = runs[runs.length - 1];
    if (first && last) tv.frame(first.start, last.start + last.length);
  };
  const keys = useRef({ tv, centre, active: props.active !== false });
  keys.current = { tv, centre, active: props.active !== false };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!keys.current.active) return;
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      const { tv, centre } = keys.current;
      if (e.key === '+' || e.key === '=') tv.zoom(ZOOM_STEP, centre());
      else if (e.key === '-' || e.key === '_') tv.zoom(1 / ZOOM_STEP, centre());
      else if (e.key === '0') tv.fit();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---- Unfold: rows leave the grid in reading order and land on the sequence ----------------
  const stepping = unfold !== null && reducedMotion();
  const startUnfold = () => {
    tv.go({ start: 0, span: count });
    setUnfold(0);
    setPlaying(!reducedMotion());
  };
  const endUnfold = useCallback(() => {
    setUnfold(null);
    setPlaying(false);
  }, []);
  useEffect(() => {
    if (!playing) return;
    const total = Math.min(7000, Math.max(2600, rows * 220));
    let last = performance.now();
    let raf = requestAnimationFrame(function step(now) {
      const dt = now - last;
      last = now;
      setUnfold((u) => (u === null ? u : Math.min(1, u + dt / total)));
      raf = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(raf);
  }, [playing, rows]);
  // Landing the last row ends the demonstration: the views at rest already show its result.
  useEffect(() => {
    if (unfold !== 1 || !playing) return;
    const timer = setTimeout(endUnfold, 500);
    return () => clearTimeout(timer);
  }, [unfold, playing, endUnfold]);
  useEffect(() => {
    if (unfold === null) return;
    const onKey = (e: globalThis.KeyboardEvent) =>
      e.key === 'Escape' && keys.current.active && endUnfold();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [unfold === null, endUnfold]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const overlay = overlayRef.current;
    const root = rootRef.current;
    const grid = gridBox.current;
    const strip = stripRef.current;
    const src = canvasRef.current;
    if (!overlay) return;
    if (unfold === null || !root || !grid || !strip || !src) {
      overlay.width = 0;
      return;
    }
    const base = root.getBoundingClientRect();
    const gr = grid.getBoundingClientRect();
    const sr = strip.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    overlay.width = Math.round(base.width * dpr);
    overlay.height = Math.round(base.height * dpr);
    const c = overlay.getContext('2d')!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.imageSmoothingEnabled = false;
    const css = getComputedStyle(overlay);
    const bg = css.getPropertyValue('--color-bg').trim();
    const film = css.getPropertyValue('--color-film').trim();
    const fg = css.getPropertyValue('--color-fg').trim();
    const line = css.getPropertyValue('--color-line').trim();
    const rowH = (p / th) * gr.height;
    const rowW = ((cols * p) / tw) * gr.width;
    const per = sr.width / tv.view.span;
    const seqY = sr.top - base.top + SEQ_RULER;
    const flying: { r: number; t: number }[] = [];
    for (let r = 0; r < rows; r++) {
      let t = rowProgress(unfold, r, rows);
      // Without motion a row is either still in the grid or already on the sequence.
      if (stepping) t = t >= 0.5 ? 1 : 0;
      const gy = gr.top - base.top + r * rowH;
      const sx = sr.left - base.left + fractionOf(tv.view, r * cols) * sr.width;
      if (t > 0) {
        // The row has left: its place in the grid stays, emptied.
        c.fillStyle = bg;
        c.globalAlpha = 0.82;
        c.fillRect(gr.left - base.left, gy, rowW, rowH);
        c.globalAlpha = 1;
      }
      if (t < 1) {
        // Its slot on the sequence is waiting.
        c.fillStyle = film;
        c.fillRect(sx, seqY, cols * per, SEQ_TILE);
        c.fillStyle = line;
        c.fillRect(sx, seqY, 1, SEQ_TILE);
      }
      if (t > 0 && t < 1) flying.push({ r, t });
    }
    // Rows in flight are drawn whole, so a row never breaks apart on the way.
    for (const { r, t } of flying.reverse()) {
      const e = smooth(t);
      const gx = gr.left - base.left;
      const gy = gr.top - base.top + r * rowH;
      const sx = sr.left - base.left + fractionOf(tv.view, r * cols) * sr.width;
      const x = gx + (sx - gx) * e;
      const y = gy + (seqY - gy) * e;
      const w = rowW + (cols * per - rowW) * e;
      const h = rowH + (SEQ_TILE - rowH) * e;
      c.drawImage(src, 0, r * p, cols * p, p, x, y, w, h);
      c.strokeStyle = fg;
      c.lineWidth = 1.5;
      c.strokeRect(x - 0.75, y - 0.75, w + 1.5, h + 1.5);
    }
  }, [unfold, stepping, rows, cols, p, tw, th, tv.view, area, tick]);

  const landed =
    unfold === null
      ? 0
      : Array.from({ length: rows }, (_, r) => rowProgress(unfold, r, rows)).filter((t) =>
          stepping ? t >= 0.5 : t >= 1,
        ).length;

  // ---- Layout -------------------------------------------------------------------------------
  const aspect = sourceWidth / sourceHeight;
  let gridW: number;
  let srcW: number;
  if (wide) {
    const availW = Math.max(0, area.width - GAP);
    const availH = Math.max(0, area.height - 28);
    gridW = Math.min((availH * tw) / th, availW * 0.5);
    srcW = Math.max(0, Math.min(availW - gridW, availH * aspect));
  } else {
    gridW = Math.min(area.width, 460, (460 * tw) / th);
    srcW = Math.min(area.width, 560);
  }
  const gridH = (gridW * th) / tw;
  const hatchSize = (size: number, shown: number) => (shown > 0 ? (7 * size) / shown : 7);

  const hatch = (id: string, unit: number) => (
    <pattern
      id={id}
      patternUnits="userSpaceOnUse"
      width={unit}
      height={unit}
      patternTransform="rotate(45)"
    >
      <rect width={unit} height={unit} fill="var(--color-film)" fillOpacity={0.78} />
      <rect width={unit / 4} height={unit} fill="var(--color-muted)" fillOpacity={0.55} />
    </pattern>
  );
  const evenOdd = (outer: string, holes: string[]) => outer + holes.join('');
  const rectPath = (x: number, y: number, w: number, h: number) => `M${x} ${y}h${w}v${h}h${-w}Z`;

  const sourceRects = blocks.map((b) => blockSourceRect(g, p, b));
  const kept = g.sourceRect;
  // One outline for the whole selection, in target pixels and mapped onto the source frame.
  const outline = outlineOf(spans);
  const gridOutline = outline
    .map(([x0, y0, x1, y1]) => `M${x0 * p} ${y0 * p}L${x1 * p} ${y1 * p}`)
    .join('');
  const pin = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const sourceOutline = outline
    .map(([x0, y0, x1, y1]) => {
      const a = targetToSource(g, x0 * p, y0 * p);
      const b = targetToSource(g, x1 * p, y1 * p);
      const ax = pin(a.x, kept.x, kept.x + kept.width);
      const ay = pin(a.y, kept.y, kept.y + kept.height);
      const bx = pin(b.x, kept.x, kept.x + kept.width);
      const by = pin(b.y, kept.y, kept.y + kept.height);
      return ax === bx && ay === by ? '' : `M${ax} ${ay}L${bx} ${by}`;
    })
    .join('');
  const bounds = sourceRects.reduce<{ x0: number; y0: number; x1: number; y1: number } | null>(
    (acc, r) =>
      !r
        ? acc
        : {
            x0: Math.min(acc?.x0 ?? Infinity, r.x),
            y0: Math.min(acc?.y0 ?? Infinity, r.y),
            x1: Math.max(acc?.x1 ?? -Infinity, r.x + r.width),
            y1: Math.max(acc?.y1 ?? -Infinity, r.y + r.height),
          },
    null,
  );
  const hasPadding = sourceRects.some((r) => !r);
  const first = runs[0];
  const last = runs[runs.length - 1];
  const sameLength = runs.every((r) => r.length === first?.length);
  const focus = sel ? null : hoverCell;
  const focusSource = focus
    ? blockSourceRect(g, p, { r0: focus.row, r1: focus.row, c0: focus.col, c1: focus.col })
    : null;

  return (
    <div
      ref={rootRef}
      id={props.panel.id}
      role="tabpanel"
      aria-labelledby={props.panel.labelledBy}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-2.5"
    >
      {/* The same patches in two pictures: where they come from, and where the grid cuts them. */}
      <section
        aria-label="Frame and patch grid"
        className="panel flex min-h-[300px] flex-1 flex-col px-5 pb-5 pt-3.5"
      >
        <div
          ref={areaRef}
          className={wide ? 'flex min-h-0 flex-1 justify-center gap-5' : 'flex flex-col gap-3'}
        >
          <div className="min-w-0 shrink-0" style={{ width: srcW || undefined }}>
            <Caption title={subject ? `${subject}, source frame` : 'No frame selected'}>
              {`${sourceWidth} × ${sourceHeight}${
                config.resizeMode === 'cover' && srcW >= 300
                  ? `, ${(g.croppedFraction * 100).toFixed(1)}% cropped away`
                  : ''
              }`}
            </Caption>
            <div
              className="relative cursor-crosshair touch-none overflow-hidden rounded-[10px] bg-well shadow-[0_0_0_1px_rgb(255_255_255/0.06)]"
              style={{ aspectRatio: aspect, viewTransitionName: props.transitionName }}
              data-testid="xray-source"
              {...pick('source')}
            >
              {url && (
                <img
                  src={url}
                  alt=""
                  draggable={false}
                  className="absolute inset-0 h-full w-full select-none"
                />
              )}
              {decoding && (
                <div
                  className="frame-pending absolute inset-0"
                  role="status"
                  aria-label="Extracting frame"
                  data-testid="xray-pending"
                />
              )}
              {capture.status === 'failed' && (
                <div
                  className="absolute inset-0 flex items-center justify-center gap-2 p-4 text-center text-fault"
                  role="alert"
                >
                  <AlertIcon />
                  This frame could not be extracted: {capture.error}
                </div>
              )}
              {!subject && (
                <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-muted">
                  Pick a sampled frame below to x-ray it.
                </div>
              )}
              {decoding && <div className="frame-pending absolute inset-0" aria-hidden />}
              {g.valid && (
                <svg
                  viewBox={`0 0 ${sourceWidth} ${sourceHeight}`}
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 h-full w-full"
                  aria-hidden
                >
                  <defs>{hatch(`${hatchId}s`, hatchSize(sourceWidth, srcW))}</defs>
                  {/* Inside what is kept, everything but the selection steps back. */}
                  {blocks.length > 0 && (
                    <path
                      fillRule="evenodd"
                      fill={DIM}
                      d={evenOdd(
                        rectPath(kept.x, kept.y, kept.width, kept.height),
                        sourceRects.map((r) => (r ? rectPath(r.x, r.y, r.width, r.height) : '')),
                      )}
                    />
                  )}
                  {/* What the resize discards. */}
                  {config.resizeMode === 'cover' && (
                    <path
                      fillRule="evenodd"
                      fill={`url(#${hatchId}s)`}
                      data-testid="xray-cropped"
                      d={evenOdd(rectPath(0, 0, sourceWidth, sourceHeight), [
                        rectPath(kept.x, kept.y, kept.width, kept.height),
                      ])}
                    />
                  )}
                  {sourceOutline && (
                    <path
                      d={sourceOutline}
                      fill="none"
                      stroke="var(--color-fg)"
                      strokeWidth={2}
                      strokeLinecap="square"
                      vectorEffect="non-scaling-stroke"
                      data-testid="xray-source-selection"
                    />
                  )}
                  {focusSource && (
                    <rect
                      x={focusSource.x}
                      y={focusSource.y}
                      width={focusSource.width}
                      height={focusSource.height}
                      fill="none"
                      stroke="var(--color-fg)"
                      strokeWidth={1}
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                </svg>
              )}
            </div>
          </div>

          <div className="min-w-0 shrink-0" style={{ width: gridW || undefined }}>
            <Caption title="Patch grid">{`${tw} × ${th}, ${p} px patches`}</Caption>
            <div
              ref={gridBox}
              tabIndex={0}
              role="group"
              aria-label="Patch grid. Arrow keys move between patches, Shift extends the selection, Escape clears it."
              onKeyDown={onGridKey}
              className="relative cursor-crosshair touch-none overflow-hidden rounded-[var(--radius-ctl)] bg-well"
              style={{ width: gridW, height: gridH }}
              data-testid="xray-grid"
              {...pick('target')}
            >
              <canvas
                ref={canvasRef}
                className="absolute inset-0 h-full w-full"
                style={{ imageRendering: 'pixelated' }}
                aria-label={`Frame resized to ${tw} by ${th} pixels`}
                data-testid="xray-canvas"
              />
              {g.valid && (
                <svg
                  viewBox={`0 0 ${tw} ${th}`}
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 h-full w-full"
                  aria-hidden
                >
                  <defs>{hatch(`${hatchId}t`, hatchSize(tw, gridW))}</defs>
                  {config.resizeMode === 'contain' && g.paddedFraction > 0 && (
                    <path
                      fillRule="evenodd"
                      fill={`url(#${hatchId}t)`}
                      data-testid="xray-padding"
                      d={evenOdd(rectPath(0, 0, tw, th), [
                        rectPath(g.destRect.x, g.destRect.y, g.destRect.width, g.destRect.height),
                      ])}
                    />
                  )}
                  {g.remainderX > 0 && (
                    <rect
                      x={cols * p}
                      y={0}
                      width={g.remainderX}
                      height={th}
                      fill="var(--color-event)"
                      fillOpacity={0.5}
                    />
                  )}
                  {g.remainderY > 0 && (
                    <rect
                      x={0}
                      y={rows * p}
                      width={cols * p}
                      height={g.remainderY}
                      fill="var(--color-event)"
                      fillOpacity={0.5}
                    />
                  )}
                  {blocks.length > 0 && (
                    <path
                      fillRule="evenodd"
                      fill={DIM}
                      d={evenOdd(
                        rectPath(0, 0, cols * p, rows * p),
                        blocks.map((b) =>
                          rectPath(
                            b.c0 * p,
                            b.r0 * p,
                            (b.c1 - b.c0 + 1) * p,
                            (b.r1 - b.r0 + 1) * p,
                          ),
                        ),
                      )}
                    />
                  )}
                  {gridW / cols >= 5 && (
                    <path
                      d={
                        Array.from({ length: cols + 1 }, (_, c) => `M${c * p} 0V${rows * p}`).join(
                          '',
                        ) +
                        Array.from({ length: rows + 1 }, (_, r) => `M0 ${r * p}H${cols * p}`).join(
                          '',
                        )
                      }
                      fill="none"
                      stroke="var(--color-light)"
                      strokeOpacity={0.4}
                      strokeWidth={1}
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                  {gridOutline && (
                    <path
                      d={gridOutline}
                      fill="none"
                      stroke="var(--color-fg)"
                      strokeWidth={2}
                      strokeLinecap="square"
                      vectorEffect="non-scaling-stroke"
                      data-testid="xray-grid-selection"
                    />
                  )}
                  {focus && (
                    <rect
                      x={focus.col * p}
                      y={focus.row * p}
                      width={p}
                      height={p}
                      fill="var(--color-light)"
                      fillOpacity={0.14}
                      stroke="var(--color-fg)"
                      strokeWidth={1.5}
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                </svg>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* The sequence: the grid read row by row, as one line. */}
      <section aria-label="Patch sequence" className="panel shrink-0 px-5 pb-3 pt-2.5">
        <div className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-1 pb-1">
          <h2 className="text-ui font-semibold">Sequence</h2>
          <span className="num text-muted">
            <span className="text-fg" data-testid="patch-count">
              {count.toLocaleString('en-US')}
            </span>{' '}
            patches ({cols} × {rows}), read row by row
          </span>
          {g.valid && count === 0 && (
            <span className="text-event" role="status" data-testid="xray-no-grid">
              A {p} px patch is larger than the {tw} × {th} target, so there is no grid to inspect.
            </span>
          )}
          {unfold === null ? (
            <div className="ml-auto flex flex-wrap items-center gap-1">
              <button
                type="button"
                className="btn mr-2 h-7"
                onClick={startUnfold}
                disabled={count < 1}
                title="Watch the grid's rows move into reading order"
                data-testid="unfold"
              >
                Unfold the grid
              </button>
              <button
                type="button"
                className="btn btn-quiet btn-icon h-7 w-7"
                aria-label="Zoom out"
                title="Zoom out (−)"
                disabled={!zoomed}
                onClick={() => tv.zoom(1 / ZOOM_STEP, centre())}
              >
                <MinusIcon />
              </button>
              <output
                className="num min-w-[48px] text-center"
                aria-label={`Showing ${Math.round(tv.view.span)} of ${count} positions`}
                data-testid="seq-zoom"
              >
                ×{magnification < 10 ? magnification.toFixed(1) : Math.round(magnification)}
              </output>
              <button
                type="button"
                className="btn btn-quiet btn-icon h-7 w-7"
                aria-label="Zoom in"
                title="Zoom in (+). Ctrl or ⌘ with the scroll wheel zooms at the pointer."
                disabled={tv.view.span <= tv.minSpan + 1e-9}
                onClick={() => tv.zoom(ZOOM_STEP, centre())}
                data-testid="seq-zoom-in"
              >
                <PlusIcon />
              </button>
              <button
                type="button"
                className="btn btn-quiet h-7 px-2"
                disabled={!zoomed}
                onClick={() => tv.fit()}
                data-testid="seq-fit"
              >
                Fit
              </button>
              <button
                type="button"
                className="btn btn-quiet h-7 px-2"
                disabled={runs.length === 0}
                onClick={zoomToSelection}
                data-testid="seq-zoom-selection"
              >
                Zoom to selection
              </button>
            </div>
          ) : (
            <div className="ml-auto flex items-center gap-2" data-testid="unfold-controls">
              <span className="num text-muted" aria-live="off" data-testid="unfold-status">
                {landed} of {rows} rows in reading order
              </span>
              {!stepping && (
                <button
                  type="button"
                  className="btn btn-icon h-7 w-7"
                  aria-label={playing ? 'Pause' : 'Play'}
                  onClick={() => {
                    if (!playing && unfold === 1) setUnfold(0);
                    setPlaying(!playing);
                  }}
                >
                  {playing ? <PauseIcon /> : <PlayIcon />}
                </button>
              )}
              <input
                type="range"
                aria-label="Unfold progress"
                className="!w-[220px]"
                min={0}
                max={1}
                step={stepping ? 1 / (rows - 1 + 1.6) : 0.001}
                value={unfold}
                onChange={(e) => {
                  setPlaying(false);
                  setUnfold(Number(e.target.value));
                }}
                data-testid="unfold-slider"
              />
              <button
                type="button"
                className="btn btn-quiet btn-icon h-7 w-7"
                aria-label="Close unfold"
                title="Close (Esc)"
                onClick={endUnfold}
              >
                <CloseIcon />
              </button>
            </div>
          )}
        </div>
        <SequenceStrip
          source={canvasRef}
          tick={tick}
          cols={cols}
          count={count}
          patchSize={p}
          tv={tv}
          runs={runs}
          hover={hover}
          onHover={setHover}
          onRange={(a, b) => setSel(rangeSelection(a, b))}
          onClear={() => setSel(null)}
          stripRef={stripRef}
        />
        <Note className="mt-1.5">
          <span className="font-semibold text-fg" data-testid="xray-banner">
            Patch geometry simulation.
          </span>{' '}
          Positions are those of a generic square grid read row by row. They are not the tokens of
          GPT, Gemini, Claude, Qwen-VL or any other model, which may tile, crop, pool or merge
          patches, so their order and count can differ.
        </Note>

        <div className="mt-3 border-t border-white/[0.06] pt-2.5">
          <TimeMap {...props.frames} patchCount={count} />
        </div>
      </section>
      <p className="sr-only">
        {budget} sampled frames of {count} patches each.
      </p>

      {props.inspector &&
        createPortal(
          <>
            <section aria-label="Patch geometry" className="flex flex-col gap-3.5 px-5 py-4">
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-ui font-semibold text-fg">Patch geometry</h2>
                <span className="rounded-full bg-white/[0.06] px-2 text-cap leading-[1.6] text-muted">
                  simulated
                </span>
              </div>
              <div className="flex flex-col gap-1.5" role="group" aria-label="Target resolution">
                <span className="label">Resize to</span>
                <div className="seg">
                  {RESOLUTIONS.map((r) => (
                    <button
                      key={r}
                      type="button"
                      aria-pressed={square && tw === r}
                      className="seg-opt num !px-0"
                      onClick={() => set({ targetWidth: r, targetHeight: r })}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex flex-col gap-1.5" role="group" aria-label="Patch size">
                <span className="label">Patch size, px</span>
                <div className="seg">
                  {PATCHES.map((ps) => (
                    <button
                      key={ps}
                      type="button"
                      aria-pressed={p === ps}
                      className="seg-opt num !px-0"
                      onClick={() => set({ patchSize: ps })}
                    >
                      {ps}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <span className="label">Resize mode</span>
                <Segmented
                  label="Resize mode"
                  value={config.resizeMode}
                  onChange={(resizeMode) => set({ resizeMode })}
                  options={[
                    { value: 'stretch', label: 'Stretch' },
                    { value: 'cover', label: 'Crop to fill' },
                    { value: 'contain', label: 'Pad to fit' },
                  ]}
                />
              </div>
              <button
                type="button"
                className="btn btn-quiet -ml-3 self-start"
                popoverTarget={customId}
              >
                Custom sizes
              </button>
              <div id={customId} popover="auto" className="w-[300px] p-5">
                <h2 className="mb-3 text-ui font-semibold">Custom sizes</h2>
                <div className="grid grid-cols-2 gap-3">
                  <NumberField
                    label="Width"
                    suffix="px"
                    value={tw}
                    min={8}
                    max={2048}
                    onChange={(v) => set({ targetWidth: Math.round(v) })}
                  />
                  <NumberField
                    label="Height"
                    suffix="px"
                    value={th}
                    min={8}
                    max={2048}
                    onChange={(v) => set({ targetHeight: Math.round(v) })}
                  />
                  <NumberField
                    label="Patch size"
                    suffix="px"
                    value={p}
                    min={2}
                    max={512}
                    onChange={(v) => set({ patchSize: Math.round(v) })}
                  />
                </div>
                <button
                  type="button"
                  className="btn mt-3 w-full"
                  onClick={() =>
                    set({
                      targetHeight: Math.max(8, Math.round((tw * sourceHeight) / sourceWidth)),
                    })
                  }
                >
                  Match the source aspect ratio
                </button>
              </div>
            </section>
            <section aria-label="Selection" className="flex flex-col px-5 py-4">
              <Caption title={sel ? 'Selection' : focus ? `Patch ${hover}` : 'Selection'}>
                {sel?.kind === 'rect'
                  ? `rows ${sel.r0} to ${sel.r1}, columns ${sel.c0} to ${sel.c1}`
                  : sel
                    ? `positions ${sel.from} to ${sel.to}`
                    : focus
                      ? `row ${focus.row}, column ${focus.col}`
                      : ''}
              </Caption>
              <div aria-live="polite" data-testid="xray-readout">
                {sel ? (
                  <>
                    <div className="flex items-baseline gap-2">
                      <span className="num text-readout font-medium" data-testid="selected-count">
                        {selected.toLocaleString('en-US')}
                      </span>
                      <span className="text-muted">
                        {selected === 1 ? 'patch' : 'patches'} of {count.toLocaleString('en-US')}
                      </span>
                      <button
                        type="button"
                        className="btn btn-quiet ml-auto h-7 px-2"
                        onClick={() => setSel(null)}
                      >
                        Clear
                      </button>
                    </div>
                    <dl className="mt-1">
                      <Row k="In the image">
                        {blocks.length === 1
                          ? `one block, ${blocks[0]!.c1 - blocks[0]!.c0 + 1} × ${blocks[0]!.r1 - blocks[0]!.r0 + 1} patches`
                          : `${blocks.length} blocks over ${spans.length} rows`}
                      </Row>
                      <Row k="In the sequence">
                        <span data-testid="selected-runs">
                          {runs.length === 1
                            ? `one run of ${first!.length.toLocaleString('en-US')}`
                            : sameLength
                              ? `${runs.length} separate runs of ${first!.length}`
                              : `${runs.length} separate runs`}
                        </span>
                      </Row>
                      <Row k="Positions">
                        {first!.start === last!.start + last!.length - 1
                          ? `${first!.start}`
                          : `${first!.start} to ${last!.start + last!.length - 1}`}
                      </Row>
                      <Row k="Source pixels">
                        {bounds
                          ? `≈ ${Math.round(bounds.x1 - bounds.x0)} × ${Math.round(bounds.y1 - bounds.y0)} px at (${Math.round(bounds.x0)}, ${Math.round(bounds.y0)})${hasPadding ? ', part padding' : ''}`
                          : 'padding only'}
                      </Row>
                    </dl>
                  </>
                ) : focus ? (
                  <dl>
                    <Row k="Position in the sequence">{hover}</Row>
                    <Row k="Source pixels">
                      {focusSource
                        ? `≈ ${Math.round(focusSource.width)} × ${Math.round(focusSource.height)} px at (${Math.round(focusSource.x)}, ${Math.round(focusSource.y)})`
                        : 'padding only'}
                    </Row>
                  </dl>
                ) : (
                  <Note>
                    {count > 0
                      ? 'Drag across the frame, the grid or the sequence to select patches. The same patches are marked in all three.'
                      : 'There are no patches to select. Choose a patch size no larger than the target.'}
                  </Note>
                )}
              </div>

              <dl className="mt-3 border-t border-line pt-2">
                {count > 0 && (
                  <>
                    <Row k="One patch to the right">1 position later</Row>
                    <Row k="One patch down">
                      <span data-testid="row-stride">{cols} positions later</span>
                    </Row>
                  </>
                )}
                <Row k="Source pixels per patch">
                  {g.valid && count > 0
                    ? `≈ ${Math.round(p / g.scaleX)} × ${Math.round(p / g.scaleY)}`
                    : 'not available'}
                </Row>
                {config.resizeMode === 'contain' && (
                  <Row k="Patches with only padding">
                    {g.emptyPatchCount} of {count}
                  </Row>
                )}
                {(g.remainderX > 0 || g.remainderY > 0) && (
                  <Row
                    k="Pixels outside the grid"
                    title="The target size is not divisible by the patch size"
                  >
                    <span className="text-event">
                      {g.remainderX} px right, {g.remainderY} px bottom
                    </span>
                  </Row>
                )}
              </dl>
              <Note className="mt-1">{MODE_TEXT[config.resizeMode]}</Note>
            </section>
          </>,
          props.inspector,
        )}

      <canvas
        ref={overlayRef}
        className="pointer-events-none absolute inset-0 z-20 h-full w-full"
        aria-hidden
      />
    </div>
  );
}
