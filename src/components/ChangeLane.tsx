import { useMemo, useState, type ReactNode } from 'react';
import type { PictureChange, PictureChangeControls } from '../hooks/usePictureChange';
import { SCAN_RATES, type ScanRate } from '../lib/change/scanner';
import { curveColumns, type ChangeSummary, type FoundInterval } from '../lib/change/summary';
import { formatTime } from '../lib/time';
import { fractionOf, type TimeView } from '../lib/timeView';
import { SmallCloseIcon } from './icons';
import { STRATEGY_META } from './strategyMeta';
import { Segmented } from './ui';

const HEIGHT = 40;

/** Why the scan is not at a final result, or what that result was, in a few words. */
export function scanStatus(track: PictureChange, duration: number): string {
  const pct = duration > 0 ? Math.min(100, Math.round((track.reachedSec / duration) * 100)) : 0;
  switch (track.status) {
    case 'off':
      return '';
    case 'scanning':
      if (track.hold === 'extraction') return `Waiting for frame extraction · ${pct}%`;
      if (track.hold === 'background') return `Paused while in the background · ${pct}%`;
      return `Scanning at ${track.rate}× · ${pct}%`;
    case 'done':
      return `Scanned at ${track.rate}×`;
    case 'cancelled':
      return `Cancelled at ${formatTime(track.reachedSec)} · the rest is not scanned`;
    case 'time-limit':
      return `Stopped at the time limit, ${formatTime(track.reachedSec)} · the rest is not scanned`;
    case 'stalled':
      return `Stopped: no new frame for 8 s at ${formatTime(track.reachedSec)}`;
    case 'failed':
      return `Scan failed${track.error ? `: ${track.error}` : ''}`;
  }
}

const sampledText = (i: FoundInterval) =>
  i.sampledBy.length
    ? `Timestamp inside from ${i.sampledBy.map((id) => STRATEGY_META[id].label).join(', ')}`
    : 'No lane has a timestamp inside';

/**
 * The read-only picture change lane: how much the picture changes between decoded frames.
 * Its intervals are measurements, kept apart from the events the user marks.
 */
export function ChangeLane({
  track,
  controls,
  summary,
  duration,
  width,
  view,
  onOpen,
  onMakeEvent,
  children,
}: {
  track: PictureChange;
  controls: PictureChangeControls;
  summary: ChangeSummary | null;
  duration: number;
  width: number;
  view: TimeView;
  onOpen: (interval: FoundInterval) => void;
  onMakeEvent: (interval: FoundInterval) => void;
  children?: ReactNode;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const x = (t: number) => fractionOf(view, t) * width;
  const intervals = summary?.intervals ?? [];
  const chosen = intervals.find((i) => i.start === picked) ?? null;
  const threshold = summary?.threshold.value ?? 0;
  const top = Math.max(threshold * 1.6, 0.05);

  const paths = useMemo(() => {
    const cols = curveColumns(
      track.rows,
      view.start,
      view.span,
      width,
      summary?.coarseLimitSec ?? Infinity,
    );
    let low = '';
    let high = '';
    cols.forEach((v, c) => {
      if (v === null) return;
      const h = Math.max(1, Math.min(1, v / top) * (HEIGHT - 4));
      const d = `M${c} ${HEIGHT}h1v${-h}h-1z`;
      if (v >= threshold) high += d;
      else low += d;
    });
    return { low, high };
  }, [track.rows, view.start, view.span, width, top, threshold, summary?.coarseLimitSec]);

  const scanning = track.status === 'scanning';
  const unsampled = intervals.filter((i) => i.sampledBy.length === 0).length;

  return (
    <section
      aria-label="Picture change"
      className="mt-2"
      data-testid="change-lane"
      data-status={track.status}
      data-hold={track.hold ?? ''}
    >
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="flex items-center gap-2 text-ui font-medium text-fg">
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden className="text-muted">
            <path
              d="M1 10h3l1.5-7 2 9L9 7h4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
          </svg>
          Picture change
        </h2>
        <Segmented
          label="Scan speed"
          value={String(track.rate)}
          options={SCAN_RATES.map((r) => ({ value: String(r), label: `${r}×` }))}
          onChange={(v) => Number(v) !== track.rate && controls.scan(Number(v) as ScanRate)}
        />
        <span className="num text-cap text-muted" data-testid="change-status" aria-live="polite">
          {scanStatus(track, duration)}
          {summary && track.status !== 'scanning' && track.rows.length > 0 && (
            <>
              {' '}
              · {intervals.length} above threshold
              {unsampled > 0 && `, ${unsampled} with no timestamp inside`}
            </>
          )}
        </span>
        {scanning ? (
          <button
            type="button"
            className="btn btn-quiet !h-7"
            data-testid="change-cancel"
            onClick={controls.cancel}
          >
            Cancel
          </button>
        ) : (
          track.status !== 'done' && (
            <button
              type="button"
              className="btn btn-quiet !h-7"
              data-testid="change-rescan"
              onClick={() => controls.scan(track.rate)}
            >
              Scan again
            </button>
          )
        )}
        <button
          type="button"
          className="btn btn-quiet btn-icon -ml-2 h-6 w-6 text-faint"
          aria-label="Remove the picture change lane"
          title="Remove lane"
          data-testid="change-remove"
          onClick={controls.off}
        >
          <SmallCloseIcon />
        </button>
      </div>

      <div
        className="relative overflow-x-clip rounded-[8px] bg-film shadow-[inset_0_0_0_1px_rgb(255_255_255/0.04)]"
        style={{ height: HEIGHT }}
        data-testid="change-track"
      >
        {summary?.unmeasured.map((s) => (
          <div
            key={s.start}
            className="change-unscanned pointer-events-none absolute inset-y-0"
            style={{ left: x(s.start), width: Math.max(0, x(s.end) - x(s.start)) }}
            title="Not scanned"
            data-testid="change-unscanned"
            data-start={s.start}
            data-end={s.end}
          />
        ))}
        {summary?.coarse.map((s) => (
          <div
            key={s.start}
            className="change-coarse pointer-events-none absolute inset-y-0"
            style={{ left: x(s.start), width: Math.max(1, x(s.end) - x(s.start)) }}
            title="Measured coarsely: the browser presented no frame to the scan in between, so a change here cannot be placed"
            data-testid="change-coarse"
            data-start={s.start}
            data-end={s.end}
          />
        ))}
        <svg
          className="pointer-events-none absolute inset-0"
          width={width}
          height={HEIGHT}
          aria-hidden
          data-testid="change-curve"
        >
          <path d={paths.low} className="fill-line-strong" />
          <path d={paths.high} className="fill-fg" />
          {track.rows.length > 0 && (
            <line
              x1={0}
              x2={width}
              y1={HEIGHT - Math.min(1, threshold / top) * (HEIGHT - 4)}
              y2={HEIGHT - Math.min(1, threshold / top) * (HEIGHT - 4)}
              className="stroke-faint"
              strokeDasharray="2 3"
            />
          )}
        </svg>
        {intervals.map((i) => {
          const span = x(i.end) - x(i.start);
          const w = Math.max(6, span);
          const left = x(i.start) - (w - span) / 2;
          if (left + w < 0 || left > width) return null;
          const none = i.sampledBy.length === 0;
          return (
            <button
              key={i.start}
              type="button"
              className={`absolute inset-y-0 rounded-[3px] transition-colors duration-150 ease-out hover:bg-fg/15 focus-visible:bg-fg/15 ${
                none
                  ? 'outline-dashed outline-1 -outline-offset-1 outline-fg/80'
                  : 'shadow-[inset_0_2px_0_var(--color-fg)]'
              } ${picked === i.start ? 'bg-fg/15' : ''}`}
              style={{ left, width: w }}
              aria-label={`Change from ${formatTime(i.start)} to ${formatTime(i.end)}, peak ${i.peak.toFixed(3)}. ${sampledText(i)}. Opens Between.`}
              data-testid="change-interval"
              data-start={i.start}
              data-end={i.end}
              data-sampled={none ? 'none' : i.sampledBy.join(' ')}
              onClick={() => {
                setPicked(i.start);
                onOpen(i);
              }}
              onFocus={() => setPicked(i.start)}
            />
          );
        })}
        {children}
        {track.status === 'scanning' && track.rows.length === 0 && (
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-cap text-faint">
            {track.hold === 'extraction'
              ? 'Starts when the sampled frames are extracted.'
              : 'Measuring how much the picture changes between frames.'}
          </span>
        )}
      </div>

      {chosen ? (
        <div
          className="mt-1 flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 text-cap"
          data-testid="change-picked"
        >
          <span className="num text-fg">
            {formatTime(chosen.start)}–{formatTime(chosen.end)}
          </span>
          <span className="num text-muted">peak {chosen.peak.toFixed(3)}</span>
          <span className="text-muted">{sampledText(chosen)}</span>
          <button
            type="button"
            className="btn btn-quiet !h-7"
            data-testid="change-open"
            onClick={() => onOpen(chosen)}
          >
            Open Between
          </button>
          <button
            type="button"
            className="btn !h-7"
            data-testid="change-make-event"
            title="Adds a new event over this interval. The detected interval stays as it is."
            onClick={() => onMakeEvent(chosen)}
          >
            Mark as event
          </button>
        </div>
      ) : (
        // Same height as the picked row, so picking an interval never moves the lane under the pointer.
        <p className="mt-1 flex min-h-7 items-center text-cap text-faint">
          {unsampled > 0
            ? 'Dashed: the picture changed between requested timestamps, and no lane has one inside. A measurement of pixels; whether a model would need that frame is not measured.'
            : intervals.length > 0
              ? 'Pick an interval to open Between there or mark it as an event.'
              : null}
        </p>
      )}
    </section>
  );
}
