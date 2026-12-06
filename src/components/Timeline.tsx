import { laneIds, laneOf, type LaneSamples } from '../lib/sampling/lanes';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import type { CaptureState } from '../hooks/useCaptures';
import { useSize } from '../hooks/useSize';
import { useFilmstrip } from '../hooks/useFilmstrip';
import { useTimelineView } from '../hooks/useTimelineView';
import type { FrameSource } from '../lib/video/pool';
import { firstMissingLane, normalizeEvent, type EventInterval } from '../lib/coverage';
import { eventRows, overlapsOf, type MarkedEvent } from '../lib/events';
import type { StrategyId } from '../lib/sampling';
import type { Sample } from '../lib/sampling/overrides';
import { extractionProgress } from '../lib/extraction';
import { clamp, formatTime, roundTime } from '../lib/time';
import { fractionOf, rulerTicks, timeAtFraction, type TimeView } from '../lib/timeView';
import { activeEventOf, type Action, type State } from '../state/store';
import { AlertIcon, MinusIcon, PlusIcon } from './icons';
import { collapsedSaving, filmHeight } from '../lib/laneSize';
import type { OnPeek } from './FrameWell';
import { Lane } from './Lane';
import { Overview } from './Overview';
import { isTyping, timeAt } from './pointer';
import { NumberField } from './ui';

/** One press of a zoom button or key: half a stop either way. */
const ZOOM_STEP = Math.SQRT2;

export interface TimelineProps {
  /** Which lanes show frames; without it, the active lane, or every lane in compare mode. */
  laneOpen?: (id: StrategyId) => boolean;
  /** Folds or opens one lane. */
  onToggleLane?: (id: StrategyId) => void;
  /** Controls placed before the overview, at the left of the navigation row. */
  navExtra?: ReactNode;
  /** The smallest film height, in pixels. */
  minFilm?: number;
  /** False while the timeline is hidden behind another view: its window shortcuts are off. */
  active: boolean;
  /** Opens the custom timestamp list. */
  onEditCustom?: () => void;
  duration: number;
  time: number;
  playing: boolean;
  onSeek: (t: number) => void;
  framePeriod: number | null;
  aspect: number;
  state: State;
  dispatch: (action: Action) => void;
  samples: LaneSamples;
  held: Record<StrategyId, Sample | null>;
  getCapture: (time: number) => CaptureState;
  onSelect: (strategy: StrategyId, sample: Sample) => void;
  onMove: (strategy: StrategyId, sample: Sample, time: number) => void;
  /** A frame extracted for a timestamp a sample is being dragged to, before it is dropped. */
  getPreview: (time: number) => CaptureState;
  onPreview: (time: number | null) => void;
  onPeek: OnPeek;
  /** The frame well, where the layout has no inspector beside the timeline to hold it. */
  well?: ReactNode;
  /** The event editor is hidden where the view has no use for it. The band still shows in the lanes. */
  showEvent: boolean;
  /** The event is the one the sample clip opened with, not one the user marked. */
  presetEvent?: boolean;
  /** Decodes the context frames drawn under each lane's veil. */
  extractor: FrameSource | null;
  /** Names the uniform film for the opening's shared-element transition. */
  transitionNames?: boolean;
  /** The picture change lane, drawn under the events at the timeline's width and view. */
  changeLane?: (lane: { width: number; view: TimeView; cursor: ReactNode }) => ReactNode;
}

/** Extraction quicker than this is not announced: the frames simply appear. */
const SLOW_EXTRACTION_MS = 600;

export function Timeline(props: TimelineProps) {
  const { duration, time, playing, onSeek, state, dispatch, samples } = props;
  const [sizeRef, { width }] = useSize<HTMLDivElement>();
  const rootRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight);
  useEffect(() => {
    const onResize = () => setViewportHeight(window.innerHeight);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const scrubbing = useRef(false);
  const event = activeEventOf(state);

  const tv = useTimelineView(duration, props.framePeriod);
  const view = tv.view;
  const viewEnd = view.start + view.span;
  /** Pixel position of a timestamp on the track. Linear, and not clamped to the track. */
  const x = (t: number) => fractionOf(view, t) * width;
  const inView = (t: number) => t >= view.start - 1e-9 && t <= viewEnd + 1e-9;
  const zoomed = view.span < duration - 1e-9;
  const magnification = view.span > 0 ? duration / view.span : 1;
  /** Zoom buttons and keys hold the playhead still when it is on screen, else the centre. */
  const anchor = () => {
    const v = tv.target();
    return time >= v.start && time <= v.start + v.span ? time : v.start + v.span / 2;
  };

  const film = useFilmstrip(
    props.extractor,
    view,
    width,
    Math.round(filmHeight(viewportHeight, props.aspect) * props.aspect),
    duration,
    !tv.moving,
  );
  const filmProps = useMemo(
    () => ({ tiles: film.tiles, getTile: film.getCapture }),
    [film.tiles, film.getCapture],
  );

  const ticks = useMemo(
    () => rulerTicks(view, Math.min(14, Math.floor(width / 76))),
    [view, width],
  );

  // Keep the playhead on screen: page forward during playback, shift just enough after a seek.
  const follow = useRef({ tv, playing });
  follow.current = { tv, playing };
  useEffect(() => {
    const { tv, playing } = follow.current;
    const v = tv.current();
    if (scrubbing.current || v.span >= duration) return;
    if (playing) {
      if (time < v.start || time > v.start + v.span) tv.set({ ...v, start: time - v.span * 0.05 });
    } else tv.show(time);
  }, [time, duration]);

  // Ctrl or Cmd with the wheel (and a trackpad pinch) zooms at the pointer; sideways scroll pans.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onWheel = (e: WheelEvent) => {
      const track = trackRef.current;
      if (!track) return;
      const rect = track.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.width : 1;
      const { tv } = follow.current;
      const v = tv.current();
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const at = timeAtFraction(v, clamp((e.clientX - rect.left) / rect.width, 0, 1));
        tv.zoom(Math.exp(clamp(-e.deltaY * unit * 0.01, -0.7, 0.7)), at, false);
        return;
      }
      const sideways = e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX;
      if (Math.abs(sideways) <= Math.abs(e.shiftKey ? 0 : e.deltaY) || v.span >= duration) return;
      e.preventDefault();
      tv.pan(((sideways * unit) / rect.width) * v.span);
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => root.removeEventListener('wheel', onWheel);
  }, [duration]);

  // Zoom keys work anywhere outside a text field.
  const keys = useRef({ tv, anchor, event, active: props.active });
  keys.current = { tv, anchor, event, active: props.active };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { tv, anchor, event, active } = keys.current;
      if (!active || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (e.key === '+' || e.key === '=') tv.zoom(ZOOM_STEP, anchor());
      else if (e.key === '-' || e.key === '_') tv.zoom(1 / ZOOM_STEP, anchor());
      else if (e.key === '0') tv.fit();
      else if ((e.key === 'e' || e.key === 'E') && event) tv.frame(event.start, event.end);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** Pointer handlers that scrub the playhead from the ruler or any lane. */
  const scrub = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      scrubbing.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      onSeek(timeAt(e.currentTarget, e.clientX, view));
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const t = timeAt(e.currentTarget, e.clientX, view);
      setHover(t);
      if (scrubbing.current) onSeek(t);
    },
    onPointerUp: () => (scrubbing.current = false),
    onPointerCancel: () => (scrubbing.current = false),
    onPointerLeave: () => setHover(null),
  };

  const keyStep = props.framePeriod ?? 1 / 30;
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const big = Math.max(keyStep, ticks.step);
    const map: Record<string, number> = {
      ArrowLeft: time - (e.shiftKey ? big : keyStep),
      ArrowRight: time + (e.shiftKey ? big : keyStep),
      PageDown: time - big,
      PageUp: time + big,
      Home: 0,
      End: duration,
    };
    const target = map[e.key];
    if (target === undefined) return;
    e.preventDefault();
    onSeek(clamp(target, 0, duration));
  };

  const cursor = (
    <>
      {hover !== null && !scrubbing.current && (
        <div
          className="pointer-events-none absolute inset-y-0 left-0 w-px bg-fg/25"
          style={{ transform: `translateX(${x(hover)}px)` }}
        />
      )}
      {inView(time) && (
        <div
          className="pointer-events-none absolute inset-y-0 left-0 z-50 -ml-px w-0.5 bg-fg"
          style={{ transform: `translateX(${x(time)}px)` }}
        />
      )}
    </>
  );

  const lanes = laneIds(samples).map((id) => ({
    id,
    expanded: props.laneOpen ? props.laneOpen(id) : state.compare || id === state.active,
  }));
  const expandedCount = lanes.filter((l) => l.expanded).length;
  const neverSaw = firstMissingLane(
    lanes
      .filter((l) => l.expanded)
      .map((l) => ({ id: l.id, times: laneOf(samples, l.id).map((x) => x.time) })),
    event,
  );
  const playheadSide = time < view.start ? 'left' : time > viewEnd ? 'right' : null;

  // How far the sampled frames of the lanes on show have come. Said only once it has taken
  // long enough to notice, and kept if a frame failed.
  const { getCapture } = props;
  const progress = extractionProgress(
    [
      ...new Set(
        lanes.filter((l) => l.expanded).flatMap((l) => laneOf(samples, l.id).map((x) => x.time)),
      ),
    ].map((t) => getCapture(t).status),
  );
  const extracting = progress.pending > 0;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!extracting) return setSlow(false);
    const timer = setTimeout(() => setSlow(true), SLOW_EXTRACTION_MS);
    return () => clearTimeout(timer);
  }, [extracting]);
  const progressLabel = extracting ? (slow ? progress.label : null) : progress.label;

  return (
    <div
      ref={rootRef}
      className="select-none px-4 pb-2.5 pt-2 [@media(min-height:820px)]:pb-3 [@media(min-height:820px)]:pt-2.5"
      data-testid="timeline"
      data-view-start={view.start}
      data-view-span={view.span}
    >
      {/* Navigation: the whole clip with a lens over what the lanes show, and the zoom controls. */}
      {/* With no inspector beside it, the frame well stays in view while the lanes scroll under it. */}
      {props.well && <div className="well-dock">{props.well}</div>}
      <div className="tl-nav flex flex-wrap items-center gap-x-4 gap-y-2 pb-1">
        {props.navExtra}
        <Overview tv={tv} duration={duration} time={time} samples={samples} event={event} />
        <div className="flex items-center gap-1" role="group" aria-label="Timeline zoom">
          <button
            type="button"
            className="btn btn-quiet btn-icon h-7 w-7"
            aria-label="Zoom out"
            title="Zoom out (−). Ctrl or ⌘ with the scroll wheel zooms at the pointer."
            disabled={!zoomed}
            onClick={() => tv.zoom(1 / ZOOM_STEP, anchor())}
            data-testid="zoom-out"
          >
            <MinusIcon />
          </button>
          <output
            className="num min-w-[52px] text-center"
            aria-label={`Magnification ${magnification.toFixed(1)} times. Showing ${view.span.toFixed(3)} of ${duration.toFixed(3)} seconds.`}
            title={`Showing ${view.span.toFixed(3)} s of ${duration.toFixed(3)} s`}
            data-testid="zoom-level"
          >
            ×{magnification < 10 ? magnification.toFixed(1) : Math.round(magnification)}
          </output>
          <button
            type="button"
            className="btn btn-quiet btn-icon h-7 w-7"
            aria-label="Zoom in"
            title="Zoom in (+). Ctrl or ⌘ with the scroll wheel zooms at the pointer."
            disabled={view.span <= tv.minSpan + 1e-9}
            onClick={() => tv.zoom(ZOOM_STEP, anchor())}
            data-testid="zoom-in"
          >
            <PlusIcon />
          </button>
          <span
            className="num ml-1 hidden whitespace-nowrap text-muted xl:inline"
            data-testid="zoom-span"
          >
            {view.span < 10 ? view.span.toFixed(3) : view.span.toFixed(1)} s shown
          </span>
          <button
            type="button"
            className="btn btn-quiet ml-1 h-7 px-2"
            title="Show the whole clip (0)"
            disabled={!zoomed}
            onClick={() => tv.fit()}
            data-testid="zoom-fit"
          >
            Fit clip
          </button>
          <button
            type="button"
            className="btn btn-quiet h-7 px-2"
            title={event ? 'Zoom to the marked event (E)' : 'Mark an event first'}
            disabled={!event}
            onClick={() => event && tv.frame(event.start, event.end)}
            data-testid="zoom-event"
          >
            Zoom to event
          </button>
        </div>
        <span
          role="status"
          className={`num ml-auto flex items-center gap-2 whitespace-nowrap text-cap ${
            extracting ? 'text-muted' : 'text-fault'
          }`}
          data-testid="extraction-progress"
        >
          {progressLabel && (
            <>
              {extracting ? (
                <span className="pulse h-1 w-1 rounded-full bg-muted" aria-hidden />
              ) : (
                <AlertIcon size={13} />
              )}
              {progressLabel}
            </>
          )}
        </span>
      </div>

      <div ref={sizeRef} className="tl-size">
        {/* Ruler: also the keyboard handle for the playhead. */}
        <div
          ref={trackRef}
          role="slider"
          tabIndex={0}
          aria-label="Playhead"
          aria-valuemin={0}
          aria-valuemax={Number(duration.toFixed(3))}
          aria-valuenow={Number(time.toFixed(3))}
          aria-valuetext={formatTime(time)}
          onKeyDown={onKeyDown}
          {...scrub}
          className="tl-ruler relative h-6 cursor-ew-resize touch-none overflow-x-clip rounded-[4px]"
        >
          {ticks.minor.map((t) => (
            <div
              key={t}
              className="pointer-events-none absolute bottom-0 h-1 w-px bg-line"
              style={{ left: x(t) }}
            />
          ))}
          {ticks.major.map((t) => (
            <div
              key={t}
              className="pointer-events-none absolute bottom-0 h-1.5 w-px bg-line-strong"
              style={{ left: x(t) }}
              data-testid="ruler-tick"
              data-time={t}
            >
              {x(t) < width - 44 && (
                <span className="num absolute bottom-2 left-1 whitespace-nowrap text-cap text-faint">
                  {formatTime(t, ticks.decimals)}
                </span>
              )}
            </div>
          ))}
          {hover !== null && !scrubbing.current && (
            <span
              className="num pointer-events-none absolute bottom-1.5 left-0 z-10 -ml-1 rounded-[4px] bg-raised px-1.5 text-cap text-fg"
              style={{ transform: `translateX(${clamp(x(hover), 0, Math.max(0, width - 64))}px)` }}
            >
              {formatTime(hover)}
            </span>
          )}
          {inView(time) && (
            <div
              className="pointer-events-none absolute bottom-0 left-0 z-50"
              style={{ transform: `translateX(${x(time)}px)` }}
              data-testid="playhead"
            >
              <span className="absolute -left-[5px] bottom-0 h-0 w-0 border-x-[5px] border-t-[7px] border-x-transparent border-t-fg" />
            </div>
          )}
          {playheadSide && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => tv.go({ ...view, start: time - view.span / 2 })}
              className={`num absolute bottom-1 z-20 rounded-[4px] bg-fg px-1.5 text-cap font-medium text-bg ${
                playheadSide === 'left' ? 'left-0' : 'right-0'
              }`}
              data-testid="playhead-offscreen"
            >
              {playheadSide === 'left' ? '← ' : ''}Playhead {formatTime(time)}
              {playheadSide === 'right' ? ' →' : ''}
            </button>
          )}
        </div>

        {lanes.map((lane) => (
          <Lane
            key={lane.id}
            {...props}
            id={lane.id}
            expanded={lane.expanded}
            announceProgress={slow}
            width={width}
            view={view}
            gliding={!tv.moving}
            onReveal={tv.show}
            viewportHeight={viewportHeight}
            extraRow={
              !props.laneOpen && lane.expanded && expandedCount < lanes.length
                ? collapsedSaving(viewportHeight, props.aspect) * (lanes.length - expandedCount)
                : 0
            }
            cursor={cursor}
            scrub={scrub}
            film={filmProps}
            transitionNames={props.transitionNames}
            neverSaw={lane.id === neverSaw}
          />
        ))}

        {props.showEvent && (
          <EventLane
            events={state.events}
            event={event}
            duration={duration}
            time={time}
            width={width}
            view={view}
            keyStep={keyStep}
            preset={!!props.presetEvent}
            dispatch={dispatch}
          >
            {cursor}
          </EventLane>
        )}

        {props.changeLane?.({ width, view, cursor })}
      </div>
    </div>
  );
}

const HANDLE = 24;
/** Height of one row of the event lane. Events that share time stack in rows. */
const ROW = 24;
/** The lane is never taller than this many full rows; with more, rows get thinner. */
const MAX_ROWS = 3;
/** A drag on the empty lane makes an event once the pointer has moved this far. */
const MAKE_PX = 3;

type EventDrag =
  | { kind: 'new'; anchor: number; x: number; made: boolean }
  | { kind: 'start'; offset: number }
  | { kind: 'end'; offset: number }
  | { kind: 'move'; offset: number; length: number; event: EventInterval };

function EventLane({
  events,
  event,
  duration,
  time,
  width,
  view,
  keyStep,
  preset,
  dispatch,
  children,
}: {
  events: MarkedEvent[];
  event: MarkedEvent | null;
  duration: number;
  time: number;
  width: number;
  view: TimeView;
  keyStep: number;
  preset: boolean;
  dispatch: (action: Action) => void;
  children: ReactNode;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const drag = useRef<EventDrag | null>(null);
  const x = (t: number) => fractionOf(view, t) * width;
  const onChange = (e: EventInterval | null) => dispatch({ type: 'event', event: e });
  const { row, rows } = eventRows(events);
  const rowH = rows <= MAX_ROWS ? ROW : Math.max(8, (MAX_ROWS * ROW) / rows);
  const overlaps = event ? overlapsOf(events, event) : [];

  const lastSet = useRef<EventInterval | null>(null);
  const set = (e: EventInterval) => {
    lastSet.current = normalizeEvent(e, duration);
    onChange(lastSet.current);
  };
  // The interval as it was when a field took focus. A boundary pushed aside by a
  // half-typed value ("1" on the way to "10") returns once the value no longer crosses it.
  const atFocus = useRef<EventInterval | null>(null);
  // An edit made elsewhere (timeline drag, keyboard) while a field has focus is the new baseline.
  if (
    atFocus.current &&
    event &&
    (event.start !== lastSet.current?.start || event.end !== lastSet.current?.end)
  ) {
    atFocus.current = event;
    lastSet.current = event;
  }

  // Handle positions from the band's left edge. Each is centred on its edge; on an event
  // narrower than a handle the two meet in the middle so each keeps a full 24 px target, and
  // at the ends of the track they stay inside it.
  const handles = (() => {
    if (!event) return { start: 0, end: 0 };
    const left = x(event.start);
    const w = Math.max(2, x(event.end) - left);
    let start = Math.min(-HANDLE / 2, w / 2 - HANDLE);
    let end = Math.max(w - HANDLE / 2, w / 2);
    // A handle pushed inward moves the other one outside the band, so part of the band is
    // still free to drag the whole event.
    if (left >= 0 && left + start < 0) {
      start = -left;
      if (end < start + HANDLE) end = Math.max(start + HANDLE, w);
    }
    if (x(event.end) <= width && left + end + HANDLE > width) {
      end = width - left - HANDLE;
      if (start > end - HANDLE) start = Math.min(end - HANDLE, -HANDLE);
    }
    return { start, end };
  })();
  // Pressing the lane keeps focus where it was, so a name or time being typed is committed first.
  const commitTyping = () => {
    const el = document.activeElement;
    if (el instanceof HTMLInputElement) el.blur();
  };
  const begin = (e: ReactPointerEvent, d: EventDrag) => {
    if (e.button !== 0) return;
    commitTyping();
    e.preventDefault();
    e.stopPropagation();
    drag.current = d;
    trackRef.current!.setPointerCapture(e.pointerId);
    apply(e.clientX);
  };
  const apply = (clientX: number) => {
    const d = drag.current;
    if (!d) return;
    const t = timeAt(trackRef.current!, clientX, view);
    const rect = trackRef.current!.getBoundingClientRect();
    // An edge follows the pointer by its grab offset. Past either end of the track it goes at
    // least to the track's end, so it reaches the clip edge and is never pulled back inward.
    const edgeAt = (offset: number) => {
      const at = roundTime(timeAtFraction(view, (clientX - rect.left) / rect.width) - offset);
      if (clientX <= rect.left) return Math.min(at, t);
      if (clientX >= rect.right) return Math.max(at, t);
      return t - offset;
    };
    switch (d.kind) {
      case 'new': {
        const span = { start: Math.min(d.anchor, t), end: Math.max(d.anchor, t) };
        if (!d.made) {
          // A click on the empty lane makes nothing; a drag across it makes a new event.
          if (Math.abs(clientX - d.x) < MAKE_PX) return;
          d.made = true;
          lastSet.current = null;
          dispatch({ type: 'event-add', event: normalizeEvent(span, duration) });
        } else set(span);
        break;
      }
      case 'start':
        if (event) set({ ...event, start: Math.min(edgeAt(d.offset), event.end) });
        break;
      case 'end':
        if (event) set({ ...event, end: Math.max(edgeAt(d.offset), event.start) });
        break;
      case 'move': {
        const start = clamp(t - d.offset, 0, duration - d.length);
        set({ ...d.event, start: roundTime(start), end: roundTime(start + d.length) });
        break;
      }
    }
  };
  const nudge = (edge: 'start' | 'end') => (e: ReactKeyboardEvent) => {
    if (!event || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    e.stopPropagation();
    const delta = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 0.5 : keyStep);
    const v = roundTime(clamp(event[edge] + delta, 0, duration));
    set(
      edge === 'start'
        ? { ...event, start: Math.min(v, event.end) }
        : { ...event, end: Math.max(v, event.start) },
    );
  };

  return (
    <section aria-label="Events" className="mt-2">
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="flex items-center gap-2 text-ui font-medium text-fg">
          <span
            className="h-2.5 w-2.5 rounded-full bg-event shadow-[0_0_8px_color-mix(in_srgb,var(--color-event)_70%,transparent)]"
            aria-hidden
          />
          Events
        </h2>
        {events.length > 0 && (
          <EventPicker events={events} active={event?.id ?? null} dispatch={dispatch} />
        )}
        {event && preset && (
          <span
            className="rounded-full px-2 text-cap leading-[1.7] text-event shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-event)_35%,transparent)]"
            title="This interval came with the sample clip. You did not mark it. Edit or delete it like any other."
            data-testid="event-preset"
          >
            Preset
          </span>
        )}
        {events.length === 0 && (
          <span className="text-muted">
            Mark short moments to check which strategies sample them.
          </span>
        )}
        <button
          type="button"
          className="btn !h-7"
          data-testid="mark-event"
          title="A new event, 0.5 s from the playhead. It becomes the active one."
          onClick={() => {
            const start = clamp(time, 0, Math.max(0, duration - 0.5));
            lastSet.current = null;
            dispatch({
              type: 'event-add',
              event: { start: roundTime(start), end: roundTime(Math.min(duration, start + 0.5)) },
            });
          }}
        >
          {events.length === 0 ? 'Mark 0.5 s at playhead' : 'New event'}
        </button>
        {event && (
          <>
            <EventName key={event.id} event={event} dispatch={dispatch} />
            <button
              type="button"
              className="btn btn-quiet !-ml-2 !h-7 !px-2"
              aria-label={`Delete ${event.label}`}
              data-testid="delete-event"
              onClick={() => onChange(null)}
            >
              Delete
            </button>
            <div
              className="flex items-center gap-3"
              onFocusCapture={() => {
                atFocus.current = event;
                lastSet.current = event;
              }}
              onBlurCapture={() => (atFocus.current = null)}
            >
              <NumberField
                inline
                label="Start"
                className="w-[132px] [&_.field]:!h-7"
                value={event.start}
                min={0}
                max={duration}
                step={0.01}
                decimals={3}
                suffix="s"
                onChange={(start) =>
                  set({ ...event, start, end: Math.max(start, (atFocus.current ?? event).end) })
                }
              />
              <NumberField
                inline
                label="End"
                className="w-[124px] [&_.field]:!h-7"
                value={event.end}
                min={0}
                max={duration}
                step={0.01}
                decimals={3}
                suffix="s"
                onChange={(end) =>
                  set({ ...event, end, start: Math.min(end, (atFocus.current ?? event).start) })
                }
              />
            </div>
            <span className="text-muted">
              lasts <span className="num text-fg">{(event.end - event.start).toFixed(3)} s</span>
            </span>
            {overlaps.length > 0 && (
              <span className="text-muted" data-testid="event-overlaps">
                overlaps <span className="text-fg">{overlaps.map((o) => o.label).join(', ')}</span>
              </span>
            )}
            <span
              className="ml-auto text-cap text-faint"
              title="Coverage compares sampled timestamps with your interval. It does not show what a model perceived."
            >
              Timestamp coverage, not perception
            </span>
          </>
        )}
      </div>

      <div
        ref={trackRef}
        className="relative cursor-cell touch-none overflow-x-clip rounded-[8px] bg-film shadow-[inset_0_0_0_1px_rgb(255_255_255/0.04)]"
        style={{ height: Math.round(rows * rowH) }}
        data-rows={rows}
        onPointerDown={(e) =>
          begin(e, {
            kind: 'new',
            anchor: timeAt(e.currentTarget, e.clientX, view),
            x: e.clientX,
            made: false,
          })
        }
        onPointerMove={(e) => apply(e.clientX)}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        {events.length === 0 && (
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-cap text-faint">
            Or drag across this lane. Keys: I sets the start, O sets the end.
          </span>
        )}
        {events
          .filter((o) => o.id !== event?.id)
          .map((o) => {
            const w = Math.max(2, x(o.end) - x(o.start));
            return (
              <div
                key={o.id}
                data-testid="event-band-other"
                data-label={o.label}
                title={`${o.label}, ${formatTime(o.start)}–${formatTime(o.end)}. Click to make it the active event.`}
                className="absolute z-10 flex cursor-pointer items-center overflow-hidden rounded-[3px] bg-event/[0.12] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-event)_45%,transparent)] hover:bg-event/20"
                style={{
                  left: x(o.start),
                  width: w,
                  top: row[o.id]! * rowH + (rowH > 12 ? 2 : 1),
                  height: rowH - (rowH > 12 ? 4 : 2),
                }}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  commitTyping();
                  lastSet.current = null;
                  dispatch({ type: 'event-select', id: o.id });
                  begin(e, {
                    kind: 'move',
                    offset: timeAt(trackRef.current!, e.clientX, view) - o.start,
                    length: o.end - o.start,
                    event: o,
                  });
                }}
              >
                {w >= 40 && rowH >= 16 && (
                  <span className="pointer-events-none truncate px-1.5 text-cap text-fg/70">
                    {o.label}
                  </span>
                )}
              </div>
            );
          })}
        {event && (
          <div
            data-testid="event-band"
            data-label={event.label}
            className="absolute flex cursor-grab items-center bg-event/30 active:cursor-grabbing"
            style={{
              left: x(event.start),
              width: Math.max(2, x(event.end) - x(event.start)),
              top: row[event.id]! * rowH,
              height: rowH,
            }}
            onPointerDown={(e) =>
              begin(e, {
                kind: 'move',
                offset: timeAt(trackRef.current!, e.clientX, view) - event.start,
                length: event.end - event.start,
                event,
              })
            }
          >
            {x(event.end) - x(event.start) >= 64 && rowH >= 16 && (
              <span className="pointer-events-none truncate px-3 text-cap font-medium text-fg">
                {event.label}
              </span>
            )}
            {(['start', 'end'] as const).map((edge) => (
              <div
                key={edge}
                role="slider"
                tabIndex={0}
                aria-label={`Event ${edge}`}
                aria-valuemin={0}
                aria-valuemax={Number(duration.toFixed(3))}
                aria-valuenow={Number(event[edge].toFixed(3))}
                aria-valuetext={formatTime(event[edge])}
                onKeyDown={nudge(edge)}
                onPointerDown={(e) =>
                  begin(e, {
                    kind: edge,
                    // Pressing a handle leaves its edge where it is until the pointer moves.
                    offset: timeAt(trackRef.current!, e.clientX, view) - event[edge],
                  })
                }
                className="absolute inset-y-0 w-6 cursor-ew-resize rounded-[3px]"
                style={{ left: handles[edge] }}
              />
            ))}
            <span className="pointer-events-none absolute inset-y-0 -left-px w-0.5 bg-event" />
            <span className="pointer-events-none absolute inset-y-0 -right-px w-0.5 bg-event" />
          </div>
        )}
        {children}
      </div>
    </section>
  );
}

/** The marked events in time order. One is active: the lane edits it and Between uses it. */
function EventPicker(props: {
  events: MarkedEvent[];
  active: string | null;
  dispatch: (action: Action) => void;
}) {
  const sorted = [...props.events].sort((a, b) => a.start - b.start || a.end - b.end);
  return (
    <div role="group" aria-label="Marked events" className="flex flex-wrap items-center gap-1">
      {sorted.map((e) => {
        const on = e.id === props.active;
        return (
          <button
            key={e.id}
            type="button"
            aria-pressed={on}
            data-testid="event-chip"
            title={`${e.label}, ${formatTime(e.start)}–${formatTime(e.end)}${on ? ', active' : ''}`}
            className={`h-7 max-w-[160px] truncate rounded-full px-2.5 text-cap transition-colors duration-150 ${
              on
                ? 'bg-event/20 font-semibold text-fg shadow-[inset_0_0_0_1.5px_var(--color-event)]'
                : 'text-muted shadow-[inset_0_0_0_1px_rgb(255_255_255/0.12)] hover:text-fg'
            }`}
            onClick={() => props.dispatch({ type: 'event-select', id: e.id })}
          >
            {e.label}
          </button>
        );
      })}
    </div>
  );
}

/** The active event's name. It is kept on Enter or on leaving the field; Escape keeps the old one. */
function EventName(props: { event: MarkedEvent; dispatch: (action: Action) => void }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-muted">
        Name
      </label>
      <input
        id={id}
        className="field !h-7 w-[112px]"
        value={draft ?? props.event.label}
        maxLength={60}
        spellCheck={false}
        onFocus={() => setDraft(props.event.label)}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'Escape') {
            cancelled.current = true;
            e.currentTarget.blur();
          }
        }}
        onBlur={() => {
          if (!cancelled.current && draft !== null) {
            props.dispatch({ type: 'event-rename', id: props.event.id, label: draft });
          }
          cancelled.current = false;
          setDraft(null);
        }}
      />
    </div>
  );
}
