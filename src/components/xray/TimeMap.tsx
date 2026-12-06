import { useMemo } from 'react';
import type { CaptureState } from '../../hooks/useCaptures';
import { useFilmstrip } from '../../hooks/useFilmstrip';
import { useMedia } from '../../hooks/useMedia';
import { useSize } from '../../hooks/useSize';
import { isInsideEvent, type EventInterval } from '../../lib/coverage';
import type { StrategyId } from '../../lib/sampling';
import type { Sample } from '../../lib/sampling/overrides';
import { formatTime } from '../../lib/time';
import type { FrameSource } from '../../lib/video/pool';
import { Film } from '../Film';
import { StrategyGlyph } from '../icons';
import { STRATEGY_META, strategyOptions } from '../strategyMeta';
import { Segmented } from '../ui';

export interface TimeMapProps {
  strategy: StrategyId;
  samples: Sample[];
  selected: Sample | null;
  aspect: number;
  getCapture: (time: number) => CaptureState;
  onSelect: (strategy: StrategyId, sample: Sample) => void;
  onStrategy: (strategy: StrategyId) => void;
  /** Strategies with a lane, in lane order. */
  strategies: StrategyId[];
  onOpenSampling: () => void;
  duration: number;
  event: EventInterval | null;
  filmExtractor: FrameSource | null;
}

/** Heights of the film, the links and the blocks; shorter on short laptop screens. */
const SIZES = { roomy: [30, 40, 46], short: [24, 26, 34] } as const;

/**
 * Where the patch sequence comes from in time. Above, the clip under its veil with one slit per
 * sampled frame, at its true timestamp. Below, the same frames as equal blocks of positions, in
 * sampling order. A line ties each slit to its block: uneven time becomes even positions.
 */
export function TimeMap(props: TimeMapProps & { patchCount: number }) {
  const short = useMedia('(max-height: 819px)');
  const [FILM_H, LINK_H, BLOCK_H] = SIZES[short ? 'short' : 'roomy'];
  const { strategy, samples, selected, patchCount, getCapture, duration, event } = props;
  const meta = STRATEGY_META[strategy];
  const [ref, { width }] = useSize<HTMLDivElement>();
  const n = samples.length;
  const total = n * patchCount;
  const from = selected ? selected.index * patchCount : 0;
  const view = useMemo(() => ({ start: 0, span: duration }), [duration]);
  const film = useFilmstrip(
    props.filmExtractor,
    view,
    width,
    Math.round(FILM_H * props.aspect),
    duration,
  );
  const tx = (t: number) => (duration > 0 ? (t / duration) * width : 0);
  const block = n > 0 ? width / n : 0;

  return (
    <section aria-label="All sampled frames" data-testid="frame-picker">
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1.5 pb-1.5">
        <h2 className="flex shrink-0 items-center gap-2 text-ui font-semibold">
          <StrategyGlyph id={strategy} color={meta.color} />
          Time to sequence
        </h2>
        <span className="num hidden shrink-0 text-faint xl:inline">
          {n} × {patchCount.toLocaleString('en-US')} ={' '}
          <span className="text-fg">{total.toLocaleString('en-US')}</span> positions
        </span>
        {selected && (
          <span className="num shrink-0 text-muted" data-testid="frame-position">
            <span className="text-fg">
              {meta.label} #{selected.index + 1}
            </span>{' '}
            at {formatTime(selected.time)}{' '}
            {patchCount > 0
              ? `holds positions ${from.toLocaleString('en-US')} to ${(from + patchCount - 1).toLocaleString('en-US')}`
              : 'holds no positions'}
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2 max-sm:w-full sm:flex-nowrap">
          <div className="w-[236px] max-sm:w-full">
            <Segmented
              label="Sampling strategy"
              value={strategy}
              onChange={props.onStrategy}
              options={strategyOptions(props.strategies)}
            />
          </div>
          <button type="button" className="btn btn-quiet h-7" onClick={props.onOpenSampling}>
            Open in Lanes
          </button>
        </div>
      </div>

      <div ref={ref} className="relative" style={{ height: FILM_H + LINK_H + BLOCK_H + 18 }}>
        <Film
          tiles={film.tiles}
          getTile={film.getCapture}
          top={0}
          height={FILM_H}
          width={width}
          view={view}
          event={event}
          missed={false}
          slits={samples.map((s) => ({
            time: s.time,
            key: s.baseIndex,
            selected: selected?.baseIndex === s.baseIndex,
            hit: isInsideEvent(s.time, event),
          }))}
          held={null}
        />

        {/* Each instant on the clip, joined to its block of positions. */}
        <svg
          className="pointer-events-none absolute left-0"
          style={{ top: FILM_H }}
          width={width}
          height={LINK_H}
          aria-hidden
        >
          {samples.map((s, i) => {
            const on = selected?.baseIndex === s.baseIndex;
            const x0 = tx(s.time);
            const x1 = block * (i + 0.5);
            return (
              <path
                key={s.baseIndex}
                d={`M${x0} 0 C${x0} ${LINK_H * 0.55} ${x1} ${LINK_H * 0.45} ${x1} ${LINK_H}`}
                fill="none"
                stroke={on ? 'var(--color-fg)' : 'rgb(255 255 255 / 0.22)'}
                strokeWidth={on ? 1.75 : 1}
              />
            );
          })}
        </svg>

        <ol className="absolute inset-x-0 flex" style={{ top: FILM_H + LINK_H, height: BLOCK_H }}>
          {samples.map((s) => {
            const on = selected?.baseIndex === s.baseIndex;
            const hit = isInsideEvent(s.time, event);
            const cap = getCapture(s.time);
            return (
              <li key={s.baseIndex} className="min-w-0 flex-1 px-[1.5px]">
                <button
                  type="button"
                  aria-pressed={on}
                  title={`#${s.index + 1} · ${formatTime(s.time)}`}
                  onClick={() => props.onSelect(strategy, s)}
                  data-testid="frame-pick"
                  data-time={s.time}
                  className="group relative block h-full w-full overflow-hidden rounded-[6px] bg-film"
                >
                  {cap.status === 'ok' && (
                    <img
                      src={cap.capture.url}
                      alt=""
                      draggable={false}
                      className={`h-full w-full object-cover transition-[filter,opacity] duration-150 ease-out ${
                        on
                          ? ''
                          : 'opacity-55 grayscale-[0.6] group-hover:opacity-85 group-hover:grayscale-0'
                      }`}
                    />
                  )}
                  {cap.status === 'pending' && <span className="frame-pending absolute inset-0" />}
                  {cap.status === 'failed' && (
                    <span className="frame-failed absolute inset-0" title={cap.error} />
                  )}
                  <span
                    className="pointer-events-none absolute inset-0 rounded-[6px]"
                    style={{
                      boxShadow: on
                        ? 'inset 0 0 0 2px var(--color-fg)'
                        : hit
                          ? 'inset 0 0 0 1.5px var(--color-event)'
                          : 'inset 0 0 0 1px rgb(255 255 255 / 0.1)',
                    }}
                  />
                  {/* The name is read from the content, so the visible number and time are in it. */}
                  <span className="sr-only">{meta.label} sample </span>
                  <span
                    className={
                      block >= 34
                        ? 'num absolute bottom-0.5 left-0.5 rounded-[4px] bg-ground/75 px-1 text-tag text-fg/90'
                        : 'sr-only'
                    }
                  >
                    {s.index + 1}
                  </span>
                  <span className="sr-only">
                    {` of ${n}, `}
                    {patchCount > 0 &&
                      `patch positions ${s.index * patchCount} to ${(s.index + 1) * patchCount - 1}, `}
                    at{' '}
                  </span>
                  {block < 84 && <span className="sr-only">{formatTime(s.time)}</span>}
                  {block >= 84 && (
                    <span
                      className={`num absolute bottom-0.5 right-0.5 rounded-[4px] bg-ground/75 px-1 text-tag ${
                        on ? 'text-fg' : 'text-fg/75'
                      }`}
                      data-testid="frame-pick-time"
                    >
                      {formatTime(s.time)}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
        <div
          className="num pointer-events-none absolute inset-x-0 flex text-tag text-faint"
          style={{ top: FILM_H + LINK_H + BLOCK_H + 3 }}
          aria-hidden
        >
          {samples.map((s, i) =>
            block >= 44 || i % Math.ceil(44 / Math.max(1, block)) === 0 ? (
              <span key={s.baseIndex} className="absolute" style={{ left: block * i + 2 }}>
                {(i * patchCount).toLocaleString('en-US')}
              </span>
            ) : null,
          )}
          <span className="absolute right-0">{total.toLocaleString('en-US')}</span>
        </div>
      </div>
    </section>
  );
}
