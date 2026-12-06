import { laneOf } from '../lib/sampling/lanes';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { eventCoverage, gapStats } from '../lib/coverage';
import { exposeLane } from '../lib/laneLayout';
import { denseNumbers, NUMBER_INSIDE_MIN } from '../lib/laneNumbers';
import type { OnPeek } from './FrameWell';
import {
  countEntries,
  formatRate,
  isValidRate,
  MAX_RATE,
  MIN_RATE,
  parseCustom,
  planRate,
  resolveSeed,
  type RateOverCap,
  type StrategyId,
} from '../lib/sampling';
import { activeEventOf, type Action, type State } from '../state/store';
import type { Sample } from '../lib/sampling/overrides';
import { clamp, formatTime, roundTime } from '../lib/time';
import { fractionOf, type TimeView } from '../lib/timeView';
import { RerollIcon, SmallCloseIcon, StrategyGlyph } from './icons';
import { inEvent, STRATEGY_META } from './strategyMeta';
import type { TimelineProps } from './Timeline';
import { COLLAPSED_FILM, filmHeight, FRAME_INSET, frameWidth } from '../lib/laneSize';
import { Film, type FilmProps } from './Film';

/** Narrowest window on a crowded sample: still visible, still something to grab. */
const SLIT_MIN = 5;
const MOVE = 'transform 220ms var(--ease-out)';

interface Props extends TimelineProps {
  id: StrategyId;
  expanded: boolean;
  width: number;
  /** The stretch of the clip on screen. Positions only: no timestamp is derived from it. */
  view: TimeView;
  /** Whether positions may ease to new values. Off while the view itself is moving. */
  gliding: boolean;
  viewportHeight: number;
  /** Asks for a sample's frame to be shown in the frame well, or releases it. */
  onPeek: OnPeek;
  /** Extra thumbnail height, given to the one lane on show when the other is collapsed. */
  extraRow?: number;
  /** Brings a timestamp into the visible range. */
  onReveal: (time: number) => void;
  cursor: ReactNode;
  scrub: object;
  film: FilmProps;
  /** Names this lane's film and event label for the opening's shared-element transition. */
  transitionNames?: boolean;
  /** Carries the opening's "never saw" label: one lane at most, as transition names are unique. */
  neverSaw?: boolean;
  /** Extraction has taken long enough to say how far each lane has come. */
  announceProgress?: boolean;
}

export function Lane(props: Props) {
  const { id, expanded, width, view, duration, time, state, dispatch, aspect, held } = props;
  const glide = props.gliding ? MOVE : undefined;
  const meta = STRATEGY_META[id];
  const list = laneOf(props.samples, id);
  const event = activeEventOf(state);
  const active = state.active === id;
  const hintId = useId();
  const seedId = useId();
  const filmRef = useRef<HTMLDivElement>(null);
  // The latest dragged time lives here too: a release can arrive before the move it follows has
  // been drawn, and the drag state of that stale render would drop the sample short.
  const press = useRef<{ x: number; moved: boolean; time?: number } | null>(null);
  const dragged = useRef(false);
  const [drag, setDrag] = useState<{ baseIndex: number; time: number } | null>(null);
  /** The sample under the pointer or holding focus: its exact timestamp is spelled out. */
  const [hot, setHot] = useState<number | null>(null);

  // While a sample is being dragged, gaps and the verdict follow it live.
  const live = drag
    ? list
        .map((s) => (s.baseIndex === drag.baseIndex ? { ...s, time: drag.time } : s))
        .sort((a, b) => a.time - b.time)
        .map((s, index) => ({ ...s, index }))
    : list;
  const times = live.map((s) => s.time);
  const gaps = gapStats(times, duration);
  const cov = event ? eventCoverage(times, event) : null;
  const nearest = cov && cov.nearestIndex !== null ? live[cov.nearestIndex]! : null;
  const manual = state.overrides[id].length;
  // How far this lane's own frames have come. Said per lane because the two lanes fill in
  // whatever order the decoder reaches them, and a lane of dark frames reads as broken otherwise.
  // A collapsed lane asks for no frames, and quick extraction is not announced at all.
  const extracted = list.filter((s) => props.getCapture(s.time).status !== 'pending').length;
  const laneExtracting = expanded && !!props.announceProgress && extracted < list.length;
  /** Pixel position of a timestamp on this lane. Linear in time and not clamped to the lane. */
  const x = (t: number) => fractionOf(view, t) * width;
  const viewEnd = view.start + view.span;
  /**
   * Whether a horizontal extent is close enough to the lane to keep mounted. The lane clips
   * what is off screen; this only drops elements that deep zoom has pushed very far away.
   */
  const near = (left: number, right: number) => right > -4000 && left < width + 4000;

  // Thumbnails never overlap: crowded ones are pushed apart and tied back to their tick.
  // The film's height depends on the window and the picture's shape only, never on how many
  // samples there are, so the panels above do not move when the budget changes.
  const RAIL = expanded
    ? Math.max(props.minFilm ?? 0, filmHeight(props.viewportHeight, aspect) + (props.extraRow ?? 0))
    : COLLAPSED_FILM;
  const railTop = 0;
  const filmH = RAIL;
  const thumbTop = FRAME_INSET;
  const thumbH = RAIL - 2 * FRAME_INSET;
  const thumbW = frameWidth(RAIL, aspect);
  // Windows are solved along the whole clip at the current zoom, so panning moves them rigidly.
  const contentWidth = view.span > 0 ? (width * duration) / view.span : width;
  const scrolled = (view.start / duration) * contentWidth;
  const expose = (at: readonly number[]) =>
    exposeLane({
      anchors: at.map((t) => (t / duration) * contentWidth),
      laneWidth: contentWidth,
      fullWidth: thumbW,
      minWidth: SLIT_MIN,
      share: 0.5,
    });
  const windows = expose(list.map((s) => s.time));
  // Gaps follow a dragged sample live, so they are dimensioned between the live positions.
  const gapWindows = drag ? expose([...times].sort((p, q) => p - q)) : windows;
  const heldSample = held[id];

  // One tab stop per lane: the selected sample, or the first. Arrow keys walk the rest.
  const selectedHere = state.selection?.strategy === id ? state.selection.baseIndex : null;
  // On a dense lane the frames are too narrow to carry their numbers; a few go below them.
  const numbered = denseNumbers(
    windows.map((w) => w.left + w.width / 2),
    list.flatMap((s, i) => (s.baseIndex === selectedHere || s.baseIndex === hot ? [i] : [])),
  );
  const tabStop = list.find((s) => s.baseIndex === selectedHere)?.baseIndex ?? list[0]?.baseIndex;
  const nudgeStep = props.framePeriod ?? 1 / 30;
  const onThumbKey = (s: Sample) => (e: ReactKeyboardEvent) => {
    const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (dir && e.altKey) {
      // Keyboard counterpart of dragging: nudge this sample's timestamp.
      e.preventDefault();
      const t = roundTime(clamp(s.time + dir * (e.shiftKey ? 0.5 : nudgeStep), 0, duration));
      props.onMove(id, s, t);
      props.onSeek(t);
      return;
    }
    const to = dir
      ? list[s.index + dir]
      : e.key === 'Home'
        ? list[0]
        : e.key === 'End'
          ? list[list.length - 1]
          : undefined;
    if (!to || to === s) return;
    e.preventDefault();
    props.onSelect(id, to);
    filmRef.current
      ?.querySelector<HTMLElement>(`[data-base-index="${to.baseIndex}"]`)
      ?.focus({ preventScroll: true });
  };

  const endDrag = (commit: boolean, s?: Sample) => {
    const p = press.current;
    press.current = null;
    if (p?.moved && p.time !== undefined) {
      dragged.current = true;
      setTimeout(() => (dragged.current = false), 0);
      if (commit && s) props.onMove(id, s, p.time);
      else if (s) props.onSeek(s.time);
    }
    setDrag(null);
    props.onPreview(null);
  };
  const cancelRef = useRef<() => void>(() => undefined);
  cancelRef.current = () =>
    endDrag(
      false,
      list.find((s) => s.baseIndex === drag?.baseIndex),
    );
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      cancelRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [dragging]);

  const thumbPointer = (s: Sample) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      press.current = { x: e.clientX, moved: false };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLButtonElement>) => {
      const p = press.current;
      if (!p) return;
      if (!p.moved && Math.abs(e.clientX - p.x) < 4) return;
      p.moved = true;
      // Follow the pointer's travel, so the sample does not jump when it was grabbed off-centre.
      // A sample cannot be dragged out of sight: zoom out or pan to carry it further.
      const rect = filmRef.current!.getBoundingClientRect();
      const t = roundTime(
        clamp(
          s.time + ((e.clientX - p.x) / rect.width) * view.span,
          Math.max(0, view.start),
          Math.min(duration, viewEnd),
        ),
      );
      p.time = t;
      setDrag({ baseIndex: s.baseIndex, time: t });
      props.onSeek(t);
      props.onPreview(t);
    },
    onPointerUp: () => endDrag(true, s),
    onPointerCancel: () => endDrag(false, s),
    onPointerEnter: () => setHot(s.baseIndex),
    onPointerLeave: () => setHot((h) => (h === s.baseIndex ? null : h)),
    onFocus: () => {
      setHot(s.baseIndex);
      // A sample that takes focus while off screen is brought into view.
      props.onReveal(s.time);
    },
    onBlur: () => setHot((h) => (h === s.baseIndex ? null : h)),
  });

  const dragSample = drag ? list.find((s) => s.baseIndex === drag.baseIndex) : undefined;
  const hotSample = dragSample ?? list.find((s) => s.baseIndex === hot);
  const preview = drag ? props.getPreview(drag.time) : null;
  const dragW = Math.min(thumbW, 28);
  // A frame replaced under the pointer never reports the pointer leaving it, so the preview
  // also closes when the pointer is next seen outside the film.
  useEffect(() => {
    if (hot === null) return;
    const check = (e: PointerEvent) => {
      const film = filmRef.current;
      if (!film || film.contains(e.target as Node) || film.contains(document.activeElement)) return;
      setHot(null);
    };
    document.addEventListener('pointermove', check);
    return () => document.removeEventListener('pointermove', check);
  }, [hot]);

  // The frame in question is shown in the workspace's frame well, never over the timeline.
  const { onPeek } = props;
  const peekIndex = expanded ? hotSample?.baseIndex : undefined;
  const peekTime = drag?.time;
  useEffect(() => {
    if (peekIndex === undefined) return;
    onPeek(
      { strategy: id, baseIndex: peekIndex, time: peekTime, source: 'lane' },
      { strategy: id, source: 'lane' },
    );
  }, [onPeek, id, peekIndex, peekTime]);
  useEffect(() => {
    if (peekIndex === undefined) return;
    return () => onPeek(null, { strategy: id, source: 'lane' });
  }, [onPeek, id, peekIndex]);

  // Gaps: the longest is always dimensioned; any other only while the pointer is in it.
  const [hoverGap, setHoverGap] = useState<number | null>(null);
  const evenlySpaced =
    gaps.intervals.length > 1 &&
    gaps.intervals.every((v) => Math.abs(v - gaps.intervals[0]!) < 1e-3);
  const missed = !!cov && !cov.hasTimestampInside;
  const chipAt = missed && event ? (x(event.start) + x(event.end)) / 2 : null;

  return (
    <section
      aria-label={meta.noun}
      className="mt-1 [@media(min-height:820px)]:mt-1.5"
      data-testid={`lane-${id}`}
      data-open={expanded}
      data-active={active}
    >
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 [@media(min-height:820px)]:min-h-8">
        {props.onToggleLane && (
          <button
            type="button"
            className="lane-fold btn btn-quiet btn-icon h-6 w-6"
            aria-expanded={expanded}
            aria-label={`${expanded ? 'Collapse' : 'Expand'} the ${meta.label.toLowerCase()} lane`}
            title={expanded ? 'Collapse to a tick strip' : 'Expand to frames'}
            data-testid={`fold-lane-${id}`}
            onClick={() => props.onToggleLane!(id)}
          >
            <span aria-hidden className="lane-fold-mark" />
          </button>
        )}
        <button
          type="button"
          aria-pressed={active}
          title={active ? undefined : `Make ${meta.label.toLowerCase()} the active strategy`}
          onClick={() => dispatch({ type: 'active', strategy: id })}
          className={`-ml-1.5 flex h-7 items-center gap-2 rounded-[var(--radius-ctl)] px-1.5 text-ui font-medium transition-colors duration-150 ease-out hover:bg-raised ${
            active ? 'text-fg' : 'text-muted'
          }`}
        >
          <StrategyGlyph id={id} color={meta.color} dim={!active} />
          {meta.label}
        </button>

        {state.lanes.length > 1 && (
          <button
            type="button"
            className="btn btn-quiet btn-icon -ml-2 h-6 w-6 text-faint"
            aria-label={`Remove the ${meta.label.toLowerCase()} lane`}
            title="Remove lane"
            data-testid={`remove-lane-${id}`}
            onClick={() => dispatch({ type: 'lane', strategy: id, on: false })}
          >
            <SmallCloseIcon />
          </button>
        )}

        {id === 'uniform' && (
          <label className="flex items-center gap-2 text-muted">
            <span className="sr-only">Uniform endpoint behaviour</span>
            <select
              className="field h-7 w-auto !bg-transparent"
              value={state.uniform.endpoints}
              title={
                state.uniform.endpoints === 'midpoint'
                  ? 't_i = (i + 0.5) · D / N'
                  : 't_i = i · D / (N − 1)'
              }
              onChange={(e) =>
                dispatch({
                  type: 'uniform',
                  config: { endpoints: e.target.value as 'midpoint' | 'inclusive' },
                })
              }
            >
              <option value="midpoint">Segment midpoints</option>
              <option value="inclusive">Include 0 and end</option>
            </select>
          </label>
        )}
        {id === 'random' && (
          <div className="flex items-center gap-1">
            <label htmlFor={seedId} className="text-faint">
              Seed
            </label>
            <input
              id={seedId}
              className="field h-7 w-[84px] !bg-transparent"
              value={state.random.seed}
              spellCheck={false}
              title={`mulberry32(${resolveSeed(state.random.seed)}), N draws on [0, D), sorted`}
              onChange={(e) => dispatch({ type: 'seed', seed: e.target.value })}
            />
            <button
              type="button"
              className="btn btn-quiet btn-icon h-7 w-7"
              aria-label="New seed"
              title="New seed"
              onClick={() =>
                dispatch({ type: 'seed', seed: String(Math.floor(Math.random() * 1_000_000)) })
              }
            >
              <RerollIcon />
            </button>
          </div>
        )}
        {id === 'rate' && <RateControls state={state} dispatch={dispatch} duration={duration} />}
        {id === 'custom' && (
          <span className="flex items-center gap-2">
            <button type="button" className="btn btn-quiet h-7 px-2" onClick={props.onEditCustom}>
              Edit list
            </button>
            <span className="num whitespace-nowrap text-faint" data-testid="custom-lane-summary">
              {customLine(state, duration)}
            </span>
          </span>
        )}

        {laneExtracting && (
          <span
            className="num flex items-center gap-1.5 whitespace-nowrap text-faint"
            data-testid={`lane-progress-${id}`}
          >
            <span className="pulse h-1 w-1 rounded-full bg-muted" aria-hidden />
            extracting {extracted} of {list.length}
          </span>
        )}

        {manual > 0 && (
          <span className="flex items-center gap-1.5 text-muted">
            {manual} moved by hand
            <button
              type="button"
              className="btn btn-quiet h-7 px-2"
              onClick={() => dispatch({ type: 'resetOverrides', strategy: id })}
            >
              Restore all
            </button>
          </span>
        )}

        <div
          role="status"
          className="ml-auto flex flex-wrap items-baseline justify-end gap-x-2 text-right"
          data-testid={`coverage-${id}`}
          data-covered={cov ? cov.hasTimestampInside : undefined}
        >
          {props.onToggleLane && !(event && !cov) && (
            <span className="lane-brief num">
              {cov ? `${cov.insideCount} of ${list.length} inside` : `${list.length} instants`}
            </span>
          )}
          {event && !cov ? (
            <span className="lane-keep text-muted">Event has no duration</span>
          ) : !cov ? (
            <span className="num text-faint">
              {list.length} instants
              {gaps.meanInterval !== null &&
                (evenlySpaced
                  ? `, every ${gaps.meanInterval.toFixed(2)} s`
                  : `, longest gap ${gaps.largest!.length.toFixed(2)} s`)}
            </span>
          ) : cov.hasTimestampInside ? (
            <>
              <span className="font-medium text-fg">
                <span className="num">{cov.insideCount}</span>{' '}
                {cov.insideCount === 1 ? 'sample' : 'samples'} inside the event
              </span>
              <span className="num text-muted">
                {cov.insideIndices.map((i) => `#${i + 1}`).join(', ')}, {cov.insideCount} of{' '}
                {list.length} inside
              </span>
            </>
          ) : (
            <>
              <span className="font-medium text-event">No sample inside the event</span>
              <span className="num text-muted">0 of {list.length} inside</span>
              {nearest && (
                <span className="text-muted">
                  nearest{' '}
                  <button
                    type="button"
                    className="num rounded-[3px] text-fg underline decoration-line-strong underline-offset-[3px] hover:decoration-fg"
                    onClick={() => props.onSelect(id, nearest)}
                  >
                    #{nearest.index + 1}
                  </button>{' '}
                  {cov.nearestAtEnd ? (
                    'on the excluded end'
                  ) : (
                    <>
                      <span className="num text-fg">{cov.nearestDistance!.toFixed(3)} s</span> away
                    </>
                  )}
                </span>
              )}
            </>
          )}
        </div>
      </div>

      <p id={hintId} className="sr-only">
        Arrow keys move between samples. Alt with the arrow keys nudges this sample by one frame, or
        half a second with Shift. You can also drag it.
      </p>

      <div
        ref={filmRef}
        data-testid={`track-${id}`}
        className="relative overflow-x-clip transition-[height] duration-200 ease-out"
        style={{ height: filmH }}
        onPointerMove={(e) => {
          const r = filmRef.current!.getBoundingClientRect();
          const t = view.start + ((e.clientX - r.left) / r.width) * view.span;
          const i = gaps.segments.findIndex((g) => t >= g.start && t < g.end);
          setHoverGap(i >= 0 ? i : null);
        }}
        onPointerLeave={() => setHoverGap(null)}
      >
        {/* Under the samples: a press on empty film scrubs the playhead. */}
        <div {...props.scrub} className="absolute inset-0 cursor-ew-resize touch-none" />

        <Film
          {...props.film}
          top={railTop}
          height={RAIL}
          width={width}
          view={view}
          event={event}
          missed={missed}
          transitionName={props.transitionNames ? `film-${id}` : undefined}
          labelTransitionName={
            props.transitionNames && props.neverSaw && missed ? 'never-saw' : undefined
          }
          slits={live.map((s) => ({
            time: s.time,
            key: s.baseIndex,
            hot: hot === s.baseIndex || drag?.baseIndex === s.baseIndex,
            selected: selectedHere === s.baseIndex,
            hit: inEvent(s.time, event),
          }))}
          held={heldSample && !drag ? { from: heldSample.time, to: time, color: meta.color } : null}
        >
          {/* Gaps, dimensioned on the film. */}
          {width > 0 &&
            gaps.segments.map((g, i) => {
              // A gap is dimensioned on the film left showing between the frames around it.
              const prev = expanded ? gapWindows[i - 1] : undefined;
              const nextWin = expanded ? gapWindows[i] : undefined;
              const from = Math.max(0, prev ? prev.left + prev.width - scrolled : x(g.start));
              const w = Math.min(width, nextWin ? nextWin.left - scrolled : x(g.end)) - from;
              const longest = g === gaps.largest;
              const strong = longest || hoverGap === i;
              // Every gap carries its length where there is room. Equal gaps are stated once.
              const edge = i === 0 || i === gaps.segments.length - 1;
              const quiet = active && !strong && (!evenlySpaced || edge) && g.length > 0;
              if ((!strong && !quiet) || w < (strong ? 54 : 44)) return null;
              // The "no sample" chip sits on the event; a gap length under it would be unreadable.
              const wide = longest && w > 150 && !evenlySpaced;
              if (chipAt !== null && Math.abs(from + w / 2 - chipAt) < (wide ? 112 : 68))
                return null;
              return (
                <div
                  key={i}
                  className="pointer-events-none absolute inset-y-0 flex items-center justify-center gap-1.5 px-2"
                  style={{ left: from, width: w }}
                  data-testid={`gap-${id}`}
                  data-strong={strong}
                >
                  {strong && <span className="h-px flex-1 bg-fg/25" />}
                  <span
                    className={`num whitespace-nowrap rounded-full px-1.5 text-cap ${
                      strong ? 'bg-ground/75 text-fg/85' : 'bg-ground/45 text-fg/50'
                    }`}
                  >
                    {wide ? 'longest gap ' : ''}
                    {g.length.toFixed(2)} s
                  </span>
                  {strong && <span className="h-px flex-1 bg-fg/25" />}
                </div>
              );
            })}
        </Film>

        {list.map((s, i) => {
          const isDragged = drag?.baseIndex === s.baseIndex;
          const selected = selectedHere === s.baseIndex;
          const isHeld = heldSample?.baseIndex === s.baseIndex;
          const isHot = hot === s.baseIndex || isDragged;
          const hit = inEvent(s.time, event);
          const main = props.getCapture(s.time);
          // A frame already extracted while dragging stands in until the lane's own copy arrives.
          const dropped = main.status === 'pending' ? props.getPreview(s.time) : main;
          const cap = dropped.status === 'ok' ? dropped : main;
          const tx = x(s.time);
          const win = windows[i] ?? { left: 0, width: 0, cropped: false };
          const left = win.left - scrolled;
          const thumbShown = near(left, left + win.width);
          if (!near(tx, tx) && !thumbShown) return null;
          return (
            <div key={s.baseIndex} style={{ opacity: isDragged ? 0.35 : 1 }}>
              {/* The marker is the timestamp itself; it never moves to make room. */}
              <div
                className="pointer-events-none absolute left-0 -ml-px w-0.5"
                style={{ top: railTop, height: RAIL, transform: `translateX(${tx}px)` }}
                data-testid={`marker-${id}`}
                data-in-event={hit}
              />
              {/* Inside the event: a pennant on the frame, so the state is a shape, not only a colour. */}
              {expanded && hit && !isDragged && (
                <span
                  className="pointer-events-none absolute left-0 z-[35] -ml-[4px] h-2 w-2 rounded-[1px] bg-event shadow-[0_0_0_1.5px_var(--color-ground)]"
                  style={{ top: thumbTop - 4, transform: `translateX(${tx}px) rotate(45deg)` }}
                  data-testid={`inside-${id}`}
                />
              )}
              {s.manual && (
                <span
                  className="pointer-events-none absolute left-0 -ml-[3.5px] h-[7px] w-[7px] rounded-[1px]"
                  style={{
                    top: railTop + RAIL - 9,
                    background: meta.color,
                    transform: `translateX(${tx}px) rotate(45deg)`,
                  }}
                  aria-hidden
                />
              )}
              {expanded && width > 0 && thumbShown && (
                <button
                  type="button"
                  data-testid={`thumb-${id}`}
                  data-status={cap.status}
                  data-time={s.time}
                  data-base-index={s.baseIndex}
                  tabIndex={s.baseIndex === tabStop ? 0 : -1}
                  onKeyDown={onThumbKey(s)}
                  aria-pressed={selected}
                  aria-describedby={hintId}
                  aria-label={`${meta.label} sample ${s.index + 1} of ${list.length}, requested ${formatTime(
                    s.time,
                  )}${s.manual ? ', moved by hand' : ''}${hit ? ', inside event interval' : ''}${
                    main.status === 'pending'
                      ? ', frame not extracted yet'
                      : main.status === 'failed'
                        ? ', frame could not be extracted'
                        : ''
                  }`}
                  {...thumbPointer(s)}
                  onClick={() => !dragged.current && props.onSelect(id, s)}
                  data-cropped={win.cropped}
                  className={`absolute left-0 touch-none overflow-hidden bg-raised shadow-[0_0_10px_rgb(0_0_0/0.7)] hover:z-40 focus-visible:z-40 ${
                    win.cropped ? 'rounded-[2px]' : 'rounded-[5px]'
                  } ${isDragged ? 'cursor-grabbing' : 'cursor-grab'}`}
                  style={{
                    top: thumbTop,
                    width: win.width,
                    height: thumbH,
                    zIndex: selected ? 30 : isHeld ? 20 : undefined,
                    transform: `translateX(${left}px)`,
                    transition: glide,
                    viewTransitionName:
                      selected && props.transitionNames ? 'picked-frame' : undefined,
                  }}
                >
                  {cap.status === 'ok' && (
                    <img
                      src={cap.capture.url}
                      alt=""
                      draggable={false}
                      className="expose h-full w-full object-cover"
                    />
                  )}
                  {cap.status === 'pending' && (
                    <span className="frame-pending absolute inset-0" aria-hidden />
                  )}
                  {cap.status === 'failed' && (
                    <span className="frame-failed absolute inset-0" title={cap.error} aria-hidden />
                  )}
                  {/* State ring drawn inside the frame, so the focus outline stays free. */}
                  <span
                    className="pointer-events-none absolute inset-0 rounded-[inherit]"
                    style={{
                      boxShadow: isDragged
                        ? 'inset 0 0 0 1px var(--color-muted)'
                        : selected
                          ? 'inset 0 0 0 2px var(--color-fg)'
                          : isHot
                            ? 'inset 0 0 0 1.5px var(--color-fg)'
                            : hit
                              ? 'inset 0 0 0 2px var(--color-event)'
                              : isHeld
                                ? `inset 0 0 0 1.5px ${meta.color}`
                                : 'inset 0 0 0 1px rgb(255 255 255 / 0.12)',
                    }}
                  />
                  {win.width >= NUMBER_INSIDE_MIN && (
                    <span className="num absolute bottom-0.5 left-0.5 rounded-[4px] bg-ground/75 px-1 text-tag text-fg/90">
                      {s.index + 1}
                    </span>
                  )}
                </button>
              )}
              {expanded &&
                width > 0 &&
                thumbShown &&
                win.width < NUMBER_INSIDE_MIN &&
                numbered.has(i) && (
                  <span
                    className={`num pointer-events-none absolute left-0 rounded-[4px] px-1 text-tag ${
                      selected || isHot
                        ? 'z-[45] bg-fg text-ground'
                        : 'z-[25] bg-ground/80 text-fg/80'
                    }`}
                    style={{
                      top: thumbTop + thumbH - 19,
                      transform: `translateX(${left + win.width / 2}px) translateX(-50%)`,
                      transition: glide,
                    }}
                    data-testid={`number-${id}`}
                    data-number={s.index + 1}
                    aria-hidden
                  >
                    {s.index + 1}
                  </span>
                )}
            </div>
          );
        })}

        {/* The sample in flight: a frame extracted for the new timestamp, never the old picture. */}
        {drag && dragSample && expanded && (
          <>
            <div
              className="pointer-events-none absolute left-0 z-40 -ml-px w-[2px] bg-fg"
              style={{
                top: 0,
                height: RAIL,
                transform: `translateX(${x(drag.time)}px)`,
              }}
            />
            <div
              className="pointer-events-none absolute left-0 z-40 overflow-hidden rounded-[6px] bg-raised"
              style={{
                top: thumbTop,
                width: dragW,
                height: thumbH,
                transform: `translateX(${clamp(x(drag.time) - dragW / 2, 0, Math.max(0, width - dragW))}px)`,
                boxShadow: '0 0 0 2px var(--color-fg), 0 10px 24px rgb(0 0 0 / 0.6)',
              }}
              data-testid="drag-preview"
              data-status={preview?.status}
            >
              {preview?.status === 'ok' ? (
                <img
                  src={preview.capture.url}
                  alt=""
                  draggable={false}
                  className="h-full w-full object-cover"
                />
              ) : (
                <span className="pulse absolute inset-0 bg-line" />
              )}
            </div>
          </>
        )}

        <div
          className="pointer-events-none absolute inset-x-0 overflow-x-clip"
          style={{ top: railTop, height: RAIL }}
        >
          {props.cursor}
        </div>
      </div>
    </section>
  );
}

function customLine(state: State, duration: number): string {
  const c = countEntries(parseCustom(state.custom.raw, state.custom.unit, duration));
  const left = c.read - c.used;
  return `${c.used} ${c.used === 1 ? 'timestamp' : 'timestamps'}${left ? `, ${left} left out` : ''}`;
}

/**
 * Rate in frames per second and what happens past the frame budget. The grid starts at 0 and
 * steps 1 / fps up to the end; the budget caps how many of its points are kept.
 */
function RateControls(props: {
  state: State;
  dispatch: (action: Action) => void;
  duration: number;
}) {
  const { state, dispatch, duration } = props;
  const rateId = useId();
  const [text, setText] = useState(String(state.rate.fps));
  const [shown, setShown] = useState(state.rate.fps);
  // Follow the stored rate when it changes elsewhere, but keep what is being typed.
  if (shown !== state.rate.fps) {
    setShown(state.rate.fps);
    setText(String(state.rate.fps));
  }
  const typed = Number(text);
  const invalid = text.trim() === '' || !isValidRate(typed);
  // Commit on Enter or leaving the field, so the digits typed on the way (1, 12 for 120) never
  // apply and clear hand-moved samples.
  const commit = () => {
    if (invalid) setText(String(state.rate.fps));
    else dispatch({ type: 'rate', config: { ...state.rate, fps: typed } });
  };
  const plan = planRate({ duration, budget: state.budget }, state.rate);
  const explain = plan.capped
    ? `${formatRate(state.rate.fps)} fps gives ${plan.gridCount} frames, more than the budget of ${state.budget}. ${
        state.rate.overCap === 'spread'
          ? `${plan.used} of them are kept, spread evenly over the whole clip.`
          : `The first ${plan.used} are kept; the clip after ${formatTime(plan.used / state.rate.fps)} is not sampled.`
      }`
    : `${formatRate(state.rate.fps)} fps gives ${plan.gridCount} frames from 0, within the budget of ${state.budget}.`;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="flex items-center gap-1">
        <label htmlFor={rateId} className="text-faint">
          Rate
        </label>
        <input
          id={rateId}
          className="field num h-7 w-[60px] !bg-transparent"
          inputMode="decimal"
          value={text}
          spellCheck={false}
          aria-invalid={invalid || undefined}
          aria-describedby={`${rateId}-plan`}
          title={`t_i = i / fps for 0 ≤ t_i < D, ${MIN_RATE}–${MAX_RATE} fps`}
          data-testid="rate-fps"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') setText(String(state.rate.fps));
          }}
          onBlur={commit}
        />
        <span className="text-faint">fps</span>
      </span>
      <label className="flex items-center text-muted">
        <span className="sr-only">When the rate exceeds the frame budget</span>
        <select
          className="field h-7 w-auto !bg-transparent"
          value={state.rate.overCap}
          title="Which frames are kept when the rate asks for more than the frame budget"
          data-testid="rate-overcap"
          onChange={(e) =>
            dispatch({
              type: 'rate',
              config: { ...state.rate, overCap: e.target.value as RateOverCap },
            })
          }
        >
          <option value="spread">Over budget: spread</option>
          <option value="first">Over budget: first frames</option>
        </select>
      </label>
      <span
        id={`${rateId}-plan`}
        className={`num whitespace-nowrap ${plan.capped ? 'text-fg/80' : 'text-faint'}`}
        title={explain}
        data-testid="rate-plan"
      >
        {invalid
          ? `${MIN_RATE}–${MAX_RATE} fps`
          : plan.capped
            ? `${plan.gridCount} → ${plan.used} kept`
            : `${plan.used} frames`}
        <span className="sr-only">. {explain}</span>
      </span>
    </span>
  );
}
