import { laneOf, type LaneSamples } from '../lib/sampling/lanes';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useCaptures, type CaptureState } from '../hooks/useCaptures';
import { useSize } from '../hooks/useSize';
import {
  betweenItems,
  gapCount,
  resolveSpan,
  slotWidth,
  spanContext,
  stepTarget,
  type BetweenItem,
  type BetweenSpan,
  type BetweenTarget,
} from '../lib/between';
import { hasDuration, type EventInterval } from '../lib/coverage';
import type { StrategyId } from '../lib/sampling';
import type { Sample } from '../lib/sampling/overrides';
import { formatTime } from '../lib/time';
import type { FrameSource } from '../lib/video/pool';
import { CloseIcon, StrategyGlyph } from './icons';
import { STRATEGY_META, strategyOptions } from './strategyMeta';
import { Segmented } from './ui';

/** Context frames are extracted at this size; samples reuse the lanes' captures. */
const CONTEXT_SIZE = 360;
/** Few context frames by default: on most footage neighbouring ones look alike. */
const DENSITY = { fewer: 5, more: 16 } as const;
type Density = keyof typeof DENSITY;

const clampAspect = (a: number) => Math.min(2.4, Math.max(0.5, a));

/**
 * What the source shows between two neighbouring samples of one strategy, opened on demand in
 * place of the timeline so the picture keeps its size. Samples keep their strategy's ring and
 * number; the frames between them are context, decoded only to be looked at. No strategy chose
 * them, and nothing claims a model saw them. Opening, stepping and closing never change the
 * samples or the selection.
 */
export function BetweenView(props: {
  open: boolean;
  /** Moves focus to the heading on opening. */
  autoFocus?: boolean;
  /** The frame budget control, kept within reach while the timeline is hidden. */
  budget?: ReactNode;
  strategy: StrategyId;
  onStrategy: (s: StrategyId) => void;
  /** Strategies with a lane, in lane order. */
  strategies: StrategyId[];
  samples: LaneSamples;
  target: BetweenTarget;
  onTarget: (t: BetweenTarget) => void;
  event: EventInterval | null;
  duration: number;
  framePeriod: number | null;
  /** Where the last video frame starts, when the browser shows the video ending early. */
  videoEnd: number | null;
  aspect: number;
  time: number;
  getSample: (time: number) => CaptureState;
  extractor: FrameSource;
  onSelect: (strategy: StrategyId, sample: Sample) => void;
  onSeek: (time: number) => void;
  onClose: () => void;
  /** Saves the frame at the playhead, sampled or context, at source resolution as a PNG. */
  onSaveFrame?: (
    item: { kind: 'sample'; sample: Sample } | { kind: 'context'; time: number },
  ) => void;
  saving?: boolean;
}) {
  const { strategy, event, target, duration } = props;
  const meta = STRATEGY_META[strategy];
  const samples = laneOf(props.samples, strategy);
  const [density, setDensity] = useState<Density>('fewer');
  const [ref, size] = useSize<HTMLDivElement>();
  const eventOk = !!event && hasDuration(event);
  const span = resolveSpan(samples, duration, event, target);
  const gaps = gapCount(samples);
  const own = span.inner.length + (span.from ? 1 : 0) + (span.to ? 1 : 0);
  const kind = span.reason === 'gap' ? 'gap' : span.inner.length ? 'event-context' : 'event-gap';

  const aspect = clampAspect(props.aspect);
  // Portrait frames get more height, so they are not reduced to slivers.
  const frameH = size.width < 600 ? 60 : props.aspect < 1 ? 104 : 76;
  const frameW = frameH * aspect;
  const slotW = slotWidth(frameW);
  // At least a few context frames, scrolled when the width holds fewer.
  const fit = Math.max(3, Math.floor((size.width + 6) / (slotW + 6)) - own);
  // Fewer fits the width; more scrolls when the width holds less than it.
  const count =
    density === 'fewer' ? Math.min(fit, DENSITY.fewer) : Math.max(Math.min(fit, DENSITY.more), 12);
  const innerKey = span.inner.map((s) => s.time).join();
  const context = useMemo(
    () => spanContext(span, event, count, props.framePeriod, props.videoEnd),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      span.start,
      span.end,
      span.reason,
      span.from !== null,
      span.to !== null,
      span.duration,
      innerKey,
      event?.start,
      event?.end,
      count,
      props.framePeriod,
      props.videoEnd,
    ],
  );
  const times = useMemo(() => context.map((c) => c.time), [context]);
  // Closed, nothing is asked for: work in flight is cancelled and decoded frames stay cached.
  const getContext = useCaptures(props.extractor, props.open ? times : [], CONTEXT_SIZE);
  const items = betweenItems(span, samples, context, event, props.framePeriod, props.videoEnd);
  // The frame Save acts on: the nearest one, since a seek can land a little before the item.
  const atPlayhead = items.reduce<(typeof items)[number] | null>(
    (best, it) =>
      !best || Math.abs(it.time - props.time) < Math.abs(best.time - props.time) ? it : best,
    null,
  );
  const nContext = items.filter((i) => i.kind === 'context').length;
  const ready = items.filter(
    (i) => i.kind === 'context' && getContext(i.time).status !== 'pending',
  ).length;

  let current = -1;
  if (props.time >= span.start && props.time <= span.end)
    items.forEach((it, i) => {
      if (it.time <= props.time + 1e-6) current = i;
    });

  const { title, extent } = describe(span, kind, meta.label);
  const gapNumber = `Gap ${span.gap + 1}${kind === 'event-context' ? `–${span.gap + span.inner.length + 1}` : ''} of ${gaps}`;

  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (props.open && props.autoFocus !== false) heading.current?.focus({ preventScroll: true });
  }, [props.open, props.autoFocus]);

  const previous = stepTarget(samples, duration, span, -1);
  const next = stepTarget(samples, duration, span, 1);
  const step = (d: -1 | 1) => {
    const to = d < 0 ? previous : next;
    if (to) props.onTarget(to);
  };
  const atFirst = !previous;
  const atLast = !next;

  const list = useRef<HTMLOListElement>(null);
  const onListKey = (e: KeyboardEvent<HTMLOListElement>) => {
    const buttons = [...(list.current?.querySelectorAll('button') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to =
      e.key === 'ArrowRight'
        ? at + 1
        : e.key === 'ArrowLeft'
          ? at - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? buttons.length - 1
              : null;
    if (to === null || at < 0) return;
    e.preventDefault();
    buttons[Math.max(0, Math.min(buttons.length - 1, to))]?.focus();
  };

  return (
    <div
      ref={ref}
      className="flex flex-col gap-2 px-4 pb-3 pt-2.5"
      data-testid="between"
      data-target={span.reason === 'event' ? 'event' : `gap-${span.gap}`}
      data-span={kind}
      data-video-end={props.videoEnd ?? 'unmeasured'}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h2
          ref={heading}
          tabIndex={-1}
          className="flex items-center gap-1.5 text-ui font-semibold !outline-none"
          data-testid="between-title"
        >
          <StrategyGlyph id={strategy} color={meta.color} size={11} />
          {title}
        </h2>
        <span className="num text-cap text-muted" data-testid="between-extent">
          {extent}
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <Segmented
            label="Strategy to look between"
            value={strategy}
            options={strategyOptions(props.strategies)}
            onChange={props.onStrategy}
          />
          <span className="flex items-center gap-1" role="group" aria-label="What to look between">
            <button
              type="button"
              className="btn btn-quiet h-7 px-2"
              onClick={() => step(-1)}
              disabled={atFirst}
              title="Previous gap"
              data-testid="between-prev"
            >
              ‹ Gap
            </button>
            <button
              type="button"
              className="btn btn-quiet h-7 px-2"
              aria-pressed={span.reason === 'event'}
              onClick={() =>
                event && props.onTarget({ kind: 'event', time: (event.start + event.end) / 2 })
              }
              disabled={!eventOk}
              title={eventOk ? 'Around the marked event' : 'Mark an event with a duration first'}
              data-testid="between-event"
            >
              Event
            </button>
            <span
              className="num min-w-[5.5rem] text-center text-cap text-muted"
              data-testid="between-gap-number"
            >
              {gapNumber}
            </span>
            <button
              type="button"
              className="btn btn-quiet h-7 px-2"
              onClick={() => step(1)}
              disabled={atLast}
              title="Next gap"
              data-testid="between-next"
            >
              Gap ›
            </button>
          </span>
          {props.budget}
          <Segmented
            label="Context frames"
            value={density}
            options={[
              { value: 'fewer', label: 'Fewer' },
              { value: 'more', label: 'More' },
            ]}
            onChange={setDensity}
          />
          {props.onSaveFrame && atPlayhead && (
            <button
              type="button"
              className="btn btn-quiet !h-7 px-2.5"
              disabled={props.saving}
              onClick={() =>
                props.onSaveFrame!(
                  atPlayhead.kind === 'sample'
                    ? { kind: 'sample', sample: atPlayhead.sample }
                    : { kind: 'context', time: atPlayhead.time },
                )
              }
              data-testid="between-save"
              title="Save the frame nearest the playhead as a PNG at the video's own resolution. Sampled and context frames are named apart."
            >
              Save {atPlayhead.kind === 'sample' ? 'sampled' : 'context'} frame
            </button>
          )}
          <button
            type="button"
            className="btn btn-quiet btn-icon h-7 w-7"
            aria-label="Close between samples (Esc)"
            title="Close (Esc). Back to the timeline."
            onClick={props.onClose}
            data-testid="between-close"
          >
            <CloseIcon />
          </button>
        </span>
      </div>

      <SpanTrack
        duration={duration}
        samples={samples}
        color={meta.color}
        event={event}
        span={span}
        time={props.time}
        onGap={(t) => props.onTarget({ kind: 'moment', time: t })}
      />

      {target.kind === 'event' && !eventOk && (
        <p className="text-cap text-muted" data-testid="between-event-gone">
          The event no longer has a duration, so this is the gap where it was.
        </p>
      )}
      {
        <>
          <ol
            ref={list}
            className="thin-scroll flex gap-1.5 overflow-x-auto pb-1"
            aria-label={`${items.length - nContext} samples and ${nContext} context frames`}
            data-testid="between-items"
            onKeyDown={onListKey}
          >
            {items.map((item, i) => (
              <Item
                key={
                  item.kind === 'sample'
                    ? `sample-${item.sample.baseIndex}`
                    : `context-${item.time}`
                }
                item={item}
                strategy={strategy}
                current={i === current}
                width={frameW}
                slot={slotW}
                aspect={aspect}
                cap={item.kind === 'sample' ? props.getSample(item.time) : getContext(item.time)}
                onClick={() =>
                  item.kind === 'sample'
                    ? props.onSelect(strategy, item.sample)
                    : props.onSeek(item.time)
                }
              />
            ))}
          </ol>
          <p className="text-cap text-muted" data-testid="between-note">
            <span className="font-medium text-fg/85">Context</span> frames are decoded here so you
            can look between samples. {meta.label} did not choose them, and a model given this
            strategy’s samples would not receive them.
            {props.framePeriod
              ? ' They are at least one estimated frame period apart; where the real frame rate is lower, two may show the same frame.'
              : ' The frame rate is not known, so two may show the same frame.'}
            <span className="num" role="status" data-testid="between-progress">
              {ready < nContext ? ` Decoding ${ready} of ${nContext}…` : ''}
            </span>
          </p>
        </>
      }
    </div>
  );
}

/**
 * The heading and extent of a stretch, measured in time. A gap is bounded by consecutive
 * samples. No frame count is given: one frame rate for the whole video cannot say how many
 * frames a stretch holds when the rate varies. An event that holds samples spans several gaps and says so,
 * so the time between its outer samples is never presented as unsampled.
 */
function describe(span: BetweenSpan, kind: 'gap' | 'event-gap' | 'event-context', label: string) {
  const from = span.from ? `${label} #${span.from.index + 1}` : 'the start';
  const to = span.to ? `#${span.to.index + 1}` : 'the end';
  const pair = span.from ? `${from} and ${to}` : `the start and ${span.to ? `${label} ${to}` : to}`;
  const range = `${formatTime(span.start)} – ${formatTime(span.end)}`;
  const length = `${(span.end - span.start).toFixed(3)} s`;
  if (kind === 'gap') return { title: `Gap between ${pair}`, extent: `${range} · ${length}` };
  if (kind === 'event-gap')
    return {
      title: `Event in the gap between ${pair}`,
      extent: `${range} · ${length} · no sample inside the event`,
    };
  const n = span.inner.length;
  const inner = span.inner.map((s) => `#${s.index + 1}`).join(', ');
  const edges = [span.start, ...span.inner.map((s) => s.time), span.end];
  const longest = Math.max(...edges.slice(1).map((e, k) => e - edges[k]!));
  return {
    title: `Event context: ${span.from ? from : 'the start'} to ${to}`,
    extent: `${range} · ${n} sample${n === 1 ? '' : 's'} inside the event (${inner}) · ${n + 1} gaps, longest ${longest.toFixed(3)} s`,
  };
}

/** The whole clip: this strategy's samples, the event, and the span being looked into. */
function SpanTrack(props: {
  duration: number;
  samples: readonly Sample[];
  color: string;
  event: EventInterval | null;
  span: BetweenSpan;
  time: number;
  onGap: (time: number) => void;
}) {
  const inSpan = (t: number) => t >= props.span.start && t <= props.span.end;
  const pct = (t: number) => `${(t / props.duration) * 100}%`;
  const ev = props.event && hasDuration(props.event) ? props.event : null;
  return (
    <div className="flex flex-col gap-0.5">
      <div
        className="relative h-5 cursor-pointer touch-none rounded-[4px] bg-film"
        data-testid="between-track"
        title="Click a gap to look into it"
        aria-hidden
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          props.onGap(((e.clientX - r.left) / r.width) * props.duration);
        }}
      >
        {ev && (
          <span
            className="absolute inset-y-0 bg-event/35"
            style={{
              left: pct(Math.min(ev.start, ev.end)),
              width: pct(Math.abs(ev.end - ev.start)),
            }}
          />
        )}
        <span
          className="absolute inset-y-0 rounded-[3px] bg-fg/10 ring-1 ring-inset ring-fg/60"
          style={{ left: pct(props.span.start), width: pct(props.span.end - props.span.start) }}
          data-testid="between-track-span"
        />
        {props.samples.map((s) => (
          <span
            key={s.baseIndex}
            className={`absolute w-[2px] -translate-x-1/2 rounded-full ${
              inSpan(s.time) ? 'inset-y-0.5' : 'inset-y-1.5 opacity-60'
            }`}
            style={{ left: pct(s.time), background: props.color }}
          />
        ))}
        <span
          className="absolute -inset-y-0.5 w-px -translate-x-1/2 bg-fg"
          style={{ left: pct(props.time) }}
        />
      </div>
    </div>
  );
}

function Item(props: {
  item: BetweenItem;
  strategy: StrategyId;
  current: boolean;
  width: number;
  slot: number;
  aspect: number;
  cap: CaptureState;
  onClick: () => void;
}) {
  const { item, cap } = props;
  const meta = STRATEGY_META[props.strategy];
  const sample = item.kind === 'sample';
  const label = sample
    ? `${meta.label} sample #${item.sample.index + 1} at ${formatTime(item.time)}`
    : `Context frame at ${formatTime(item.time)}, not a sample`;
  return (
    <li
      className="flex min-w-0 shrink-0 flex-col gap-1"
      style={{ width: props.slot }}
      data-kind={item.kind}
      data-time={item.time}
      data-inside={item.inside}
    >
      <button
        type="button"
        onClick={props.onClick}
        aria-label={`${label}${item.inside ? ', inside event interval' : ''}`}
        aria-current={props.current ? 'true' : undefined}
        className={`relative overflow-hidden bg-raised ${
          sample ? 'rounded-[6px]' : 'rounded-[3px]'
        }`}
        style={{ width: props.width, aspectRatio: props.aspect }}
      >
        {cap.status === 'ok' && (
          <img
            src={cap.capture.url}
            alt=""
            draggable={false}
            className={`h-full w-full object-cover ${sample ? '' : 'opacity-80'}`}
          />
        )}
        {cap.status === 'pending' && <span className="frame-pending absolute inset-0" />}
        {cap.status === 'failed' && <span className="frame-failed absolute inset-0" />}
        <span
          className="pointer-events-none absolute inset-0 rounded-[inherit]"
          style={{
            boxShadow: sample
              ? `inset 0 0 0 2px ${meta.color}`
              : 'inset 0 0 0 1px rgb(255 255 255 / 0.16)',
          }}
          aria-hidden
        />
        {sample && (
          <span className="num absolute left-1 top-1 flex items-center gap-1 rounded-[4px] bg-ground/80 px-1 text-tag text-fg">
            <StrategyGlyph id={props.strategy} color={meta.color} size={9} />
            {item.sample.index + 1}
          </span>
        )}
        {props.current && (
          <span
            className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-fg"
            aria-hidden
          />
        )}
      </button>
      <span
        className={`h-[3px] rounded-full ${item.inside ? 'bg-event' : 'bg-transparent'}`}
        style={{ width: props.width }}
        aria-hidden
      />
      <span className="num flex flex-col whitespace-nowrap text-tag leading-[1.3]">
        <span className={sample ? 'font-medium text-fg' : 'text-muted'}>
          {sample ? `Sample #${item.sample.index + 1}` : 'context'}
        </span>
        <span className="text-faint">{formatTime(item.time).replace(/^0:/, '')} s</span>
      </span>
    </li>
  );
}
