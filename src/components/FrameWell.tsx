import type { CaptureState } from '../hooks/useCaptures';
import { formatTime } from '../lib/time';
import type { StrategyId } from '../lib/sampling';
import { STRATEGY_META } from './strategyMeta';
import { DownloadIcon, StrategyGlyph } from './icons';

/** A sampled frame asked for by pointing at it or focusing it, in a lane or in the held strip. */
export interface Peek {
  strategy: StrategyId;
  baseIndex: number;
  /** Where the sample is being dragged to, when it is in flight. */
  time?: number;
  source: 'lane' | 'held';
}

/**
 * Shows a frame in the well, or releases the one `owner` put there. A release from a lane or
 * a held frame the pointer has already left must not clear what the next one has shown.
 */
export type OnPeek = (peek: Peek | null, owner: Pick<Peek, 'source' | 'strategy'>) => void;

export interface WellFrame {
  strategy: StrategyId;
  /** Zero-based position among the strategy's samples. */
  index: number;
  count: number;
  /** The timestamp on show: the sample's own, or where it is being dragged to. */
  time: number;
  cap: CaptureState;
  /** Why this frame is on show. */
  role: 'selected' | 'pointed' | 'held' | 'moving';
  /** Seconds between the frame and the playhead, for a held frame. */
  age?: number;
  /** The held frame predates the event the playhead is inside. */
  stale?: boolean;
  /** Seconds the sample has been dragged from its timestamp. */
  delta?: number;
}

const ROLE = { selected: 'Selected', pointed: 'Preview', held: 'Held', moving: 'Moving' } as const;

/**
 * The one place a sampled frame is shown larger. It has its own area, so it never floats over
 * the source, the timeline or their controls: the selected frame rests here, and a frame that
 * is pointed at, focused or dragged takes its place for as long as that lasts.
 */
export function FrameWell(props: {
  frame: WellFrame | null;
  layout: 'panel' | 'row';
  aspect: number;
  /** Saves the frame on show at the video's own resolution; given only for the selected one. */
  onSave?: () => void;
  saving?: boolean;
}) {
  const { frame, layout } = props;
  const row = layout === 'row';
  const meta = frame ? STRATEGY_META[frame.strategy] : null;
  const save = frame && props.onSave && (
    <button
      type="button"
      className={`btn btn-quiet btn-icon h-7 w-7 shrink-0 ${row ? 'ml-auto' : '-my-1.5 -mr-1.5'}`}
      onClick={props.onSave}
      disabled={props.saving}
      aria-label="Save frame as PNG"
      title="Save frame as PNG, decoded again at the video's own resolution"
      data-testid="save-frame"
    >
      <DownloadIcon />
    </button>
  );
  return (
    <div
      className={row ? 'flex items-center gap-3' : 'flex flex-col gap-2'}
      data-testid="frame-well"
      data-role={frame?.role ?? 'empty'}
    >
      <div
        className={`frame-well relative flex shrink-0 items-center justify-center ${
          row ? 'h-[72px] sm:h-[88px]' : 'h-[148px] w-full [@media(max-height:800px)]:h-[100px]'
        }`}
        style={row ? { aspectRatio: Math.min(16 / 9, Math.max(0.6, props.aspect)) } : undefined}
      >
        {!frame ? null : frame.cap.status === 'ok' ? (
          <img
            src={frame.cap.capture.url}
            alt=""
            draggable={false}
            className="max-h-full max-w-full rounded-[9px]"
          />
        ) : frame.cap.status === 'failed' ? (
          <span className="frame-failed absolute inset-0 rounded-[9px]" />
        ) : (
          <span className="frame-pending absolute inset-0 rounded-[9px]" />
        )}
      </div>
      {frame && meta ? (
        <div
          className={`num flex min-w-0 text-cap leading-[1.35] ${
            row ? 'flex-col gap-0.5' : 'flex-wrap items-center gap-x-2'
          }`}
          aria-live="off"
        >
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <StrategyGlyph id={frame.strategy} color={meta.color} size={11} />
            <span className="font-medium text-fg">
              #{frame.index + 1} of {frame.count}
            </span>
            <span className="text-muted">{formatTime(frame.time)}</span>
          </span>
          <span
            className={`whitespace-nowrap ${row ? '' : 'ml-auto'} ${
              frame.stale ? 'text-event' : 'text-muted'
            }`}
            data-testid="frame-well-state"
          >
            {frame.role === 'held' && frame.age !== undefined
              ? `Held · ${frame.age.toFixed(3)} s old${frame.stale ? ' · before event' : ''}`
              : frame.role === 'moving' && frame.delta !== undefined
                ? `Moving ${frame.delta >= 0 ? '+' : '−'}${Math.abs(frame.delta).toFixed(3)} s`
                : ROLE[frame.role]}
          </span>
          {!row && save}
        </div>
      ) : (
        <p className="text-cap text-muted">
          Point at a sampled frame, or focus it, to see it here.
        </p>
      )}
      {row && save}
    </div>
  );
}
