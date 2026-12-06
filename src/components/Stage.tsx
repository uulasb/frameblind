import { laneOf, type LaneSamples } from '../lib/sampling/lanes';
import { useState, type RefObject } from 'react';
import { useSize } from '../hooks/useSize';
import type { CaptureState } from '../hooks/useCaptures';
import type { Player } from '../hooks/usePlayer';
import { isInsideEvent, type EventInterval } from '../lib/coverage';
import type { StrategyId } from '../lib/sampling';
import type { Sample } from '../lib/sampling/overrides';
import type { VideoMeta } from '../lib/video/loadVideo';
import type { OnPeek } from './FrameWell';
import { stageLayout } from '../lib/stageLayout';
import { formatTime } from '../lib/time';
import { PauseIcon, PlayIcon, StepBackIcon, StepForwardIcon, StrategyGlyph } from './icons';
import { STRATEGY_META } from './strategyMeta';
import { onRadioGroupKey, radioTabIndex } from './ui';

export function Caption({
  title,
  color,
  children,
}: {
  title: string;
  color?: string;
  /** Short status text. Shown in full on hover when it is cut off. */
  children?: string;
}) {
  return (
    <div className="flex h-7 items-center justify-between gap-3">
      <h2
        className="min-w-0 shrink-[4] truncate text-ui font-medium"
        style={{ color }}
        title={title}
      >
        {title}
      </h2>
      <div className="num shrink-0 text-faint" title={children}>
        {children}
      </div>
    </div>
  );
}

/** What fills the stage: the clip itself, or one strategy's held frame. */
export type Channel = 'source' | StrategyId;

interface Props {
  videoRef: RefObject<HTMLVideoElement | null>;
  src: string;
  player: Player;
  onError: () => void;
  aspect: number;
  duration: number;
  frameStep: number;
  channel: Channel;
  onChannel: (c: Channel) => void;
  shown: StrategyId[];
  samples: LaneSamples;
  held: Record<StrategyId, Sample | null>;
  event: EventInterval | null;
  getCapture: (time: number) => CaptureState;
  onSelect: (strategy: StrategyId, sample: Sample) => void;
  /** Asks for a held frame to be shown in the frame well, or releases it. */
  onPeek: OnPeek;
  meta: VideoMeta;
  className?: string;
}

/**
 * The stage. The source plays here; a strategy's held frame can take its place, and every
 * strategy's held frame sits in a corner as a still. A held frame is the most recent sampled
 * frame at or before the playhead. It is a statement about timestamps, not about perception.
 */
export function StageCanvas(props: Props) {
  const { player, aspect, channel, shown, samples, held, event, getCapture, duration } = props;
  const time = player.time;
  const heldMain = channel === 'source' ? null : held[channel];
  const heldCap = heldMain ? getCapture(heldMain.time) : null;
  const insideNow = isInsideEvent(time, event);

  const channels: { id: Channel; label: string }[] = [
    { id: 'source', label: 'Source' },
    ...shown.map((id) => ({
      id: id as Channel,
      label: STRATEGY_META[id].short,
    })),
  ];

  // Controls go under the picture, or beside it when the picture leaves the room (portrait).
  const [rootRef, root] = useSize<HTMLDivElement>();
  const [barRef, bar] = useSize<HTMLDivElement>();
  const [barUnder, setBarUnder] = useState(56);
  const layout = stageLayout(root.width, root.height, aspect, barUnder);
  const beside = layout.controls === 'beside';
  if (!beside && bar.height > 0 && Math.abs(bar.height - barUnder) > 0.5) setBarUnder(bar.height);
  const setPeek = (id: StrategyId, on: boolean) => {
    const sample = on ? held[id] : null;
    props.onPeek(sample ? { strategy: id, baseIndex: sample.baseIndex, source: 'held' } : null, {
      strategy: id,
      source: 'held',
    });
  };

  return (
    <div
      ref={rootRef}
      className={`stage-root relative flex min-h-0 flex-1 flex-col ${props.className ?? ''}`}
      data-controls={layout.controls}
    >
      <div
        // On a narrow window the stage has a fixed height: taller for a portrait picture.
        className={`stage-box relative min-h-0 flex-1 justify-center gap-4 p-3 pb-2.5 max-lg:flex-none ${
          aspect < 1 ? 'max-lg:h-[min(120vw,60vh)]' : 'max-lg:h-[min(58vw,500px)]'
        }`}
        style={{ ['--aspect' as string]: aspect }}
        data-testid="stage-box"
      >
        <div
          className="stage-picture relative mx-auto overflow-hidden rounded-[12px] bg-well shadow-[0_0_0_1px_rgb(255_255_255/0.06),0_30px_60px_-20px_rgb(0_0_0/0.8)]"
          style={{ ['--aspect' as string]: aspect }}
        >
          <video
            ref={props.videoRef}
            src={props.src}
            playsInline
            preload="auto"
            onClick={player.toggle}
            onError={props.onError}
            data-testid="player"
            className="absolute inset-0 h-full w-full object-contain transition-opacity duration-200 ease-out"
            style={{ opacity: heldMain ? 0 : 1 }}
          />
          {channel !== 'source' && (
            <button
              type="button"
              className="absolute inset-0 block h-full w-full"
              onClick={player.toggle}
              aria-label={player.playing ? 'Pause' : 'Play'}
              data-testid="held-main"
            >
              {heldCap?.status === 'ok' && (
                <img
                  src={heldCap.capture.url}
                  alt=""
                  draggable={false}
                  className="absolute inset-0 h-full w-full object-contain"
                />
              )}
              {!heldMain && (
                <span className="absolute inset-0 flex items-center justify-center text-muted">
                  No frame sampled yet at {formatTime(time)}
                </span>
              )}
            </button>
          )}
        </div>
      </div>
      {/* Controls sit under the picture, never on it: every source pixel stays visible. */}
      <div
        ref={barRef}
        className="stage-bar grid shrink-0 items-center gap-x-3 gap-y-2 px-3 pb-3"
        data-testid="stage-bar"
      >
        {/* Which picture fills the stage. */}
        <div
          role="radiogroup"
          aria-label="Stage shows"
          onKeyDown={onRadioGroupKey}
          className="stage-pill stage-held relative flex gap-0.5 justify-self-start rounded-[15px] p-1"
        >
          {channels.map((c, i) => {
            const on = c.id === channel;
            const tabIndex = radioTabIndex(
              on,
              i,
              channels.some((x) => x.id === channel),
            );
            const pressed = on
              ? 'bg-white/[0.13] text-fg shadow-[inset_0_0_0_1px_rgb(255_255_255/0.16)]'
              : 'text-fg/70 hover:bg-white/[0.05] hover:text-fg';
            if (c.id === 'source') {
              return (
                <button
                  key={c.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  tabIndex={tabIndex}
                  onClick={() => props.onChannel('source')}
                  className={`flex h-10 items-center rounded-[11px] px-3.5 text-ui font-medium transition-colors duration-150 ease-out ${pressed}`}
                >
                  Source
                </button>
              );
            }
            // A held frame: the most recent sampled frame at or before the playhead.
            const id = c.id;
            const meta = STRATEGY_META[id];
            const list = laneOf(samples, id);
            const sample = held[id];
            const next = sample ? list[sample.index + 1] : list[0];
            const cap = sample ? getCapture(sample.time) : null;
            const from = sample ? sample.time : 0;
            const to = next ? next.time : duration;
            const progress = to > from ? Math.min(1, Math.max(0, (time - from) / (to - from))) : 1;
            const stale = insideNow && !!sample && sample.time < event!.start;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={tabIndex}
                onClick={() => props.onChannel(id)}
                onPointerEnter={() => setPeek(id, true)}
                onPointerLeave={() => setPeek(id, false)}
                onFocus={() => setPeek(id, true)}
                onBlur={() => setPeek(id, false)}
                aria-label={
                  sample
                    ? `${meta.label} held frame: sample ${sample.index + 1} of ${list.length}, ${(time - sample.time).toFixed(3)} seconds old${stale ? ', from before the event began' : ''}. Show it on the stage.`
                    : `${meta.label} held frame: no frame sampled yet`
                }
                className={`flex h-10 items-center gap-2 rounded-[11px] pl-1 pr-2.5 text-left transition-colors duration-150 ease-out ${pressed}`}
                data-testid={`monitor-${id}`}
              >
                <span
                  className="held-thumb relative block h-8 shrink-0 overflow-hidden rounded-[7px] bg-well"
                  style={{ aspectRatio: Math.min(16 / 9, Math.max(0.5, aspect)) }}
                >
                  {cap?.status === 'ok' && (
                    <img
                      src={cap.capture.url}
                      alt=""
                      draggable={false}
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  )}
                  {cap?.status === 'pending' && <span className="frame-pending absolute inset-0" />}
                  {cap?.status === 'failed' && (
                    <span className="frame-failed absolute inset-0" title={cap.error} />
                  )}
                  <span
                    className="pointer-events-none absolute inset-0 rounded-[7px]"
                    style={{
                      boxShadow: stale
                        ? 'inset 0 0 0 1.5px var(--color-event)'
                        : 'inset 0 0 0 1px rgb(255 255 255 / 0.12)',
                    }}
                  />
                  {/* How far the playhead has run toward the next sample. */}
                  <span
                    className="absolute bottom-0 left-0 h-[2px]"
                    style={{
                      width: `${progress * 100}%`,
                      background: stale ? 'var(--color-event)' : meta.color,
                    }}
                  />
                </span>
                <span className="flex min-w-0 flex-col leading-[1.25]">
                  <span className="flex items-center gap-1.5 whitespace-nowrap">
                    <StrategyGlyph id={id} color={meta.color} size={11} />
                    <span className="text-ui font-medium text-fg">{meta.short}</span>
                    {/* Sized for its widest value, so the transport beside it never moves. */}
                    <span className="stage-long num inline-grid text-cap text-fg/55">
                      <span className="invisible [grid-area:1/1]" aria-hidden>
                        #{list.length} of {list.length}
                      </span>
                      {sample && (
                        <span className="[grid-area:1/1]">
                          #{sample.index + 1} of {list.length}
                        </span>
                      )}
                    </span>
                  </span>
                  <span
                    className={`num inline-grid whitespace-nowrap text-cap ${stale ? 'text-event' : 'text-fg/60'}`}
                  >
                    <span className="invisible [grid-area:1/1]" aria-hidden>
                      held {duration.toFixed(3)} s
                    </span>
                    <span className="[grid-area:1/1]" data-testid={`readout-${id}`}>
                      {sample ? `held ${(time - sample.time).toFixed(3)} s` : 'no frame yet'}
                    </span>
                    {stale && <span className="sr-only">, from before the event began</span>}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {/* Transport. */}
        <div className="stage-pill stage-transport flex h-11 items-center gap-1 rounded-full pl-1 pr-4">
          <button
            type="button"
            className="flex h-9 w-9 items-center justify-center rounded-full text-fg/80 transition-colors hover:bg-white/10 hover:text-fg"
            onClick={() => player.seek(time - props.frameStep)}
            aria-label="Step back one frame"
            title="Step back about one frame (,)"
          >
            <StepBackIcon />
          </button>
          <button
            type="button"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-fg text-ground transition-transform active:scale-95"
            onClick={player.toggle}
            aria-label={player.playing ? 'Pause' : 'Play'}
            title="Space"
          >
            {player.playing ? <PauseIcon /> : <PlayIcon />}
          </button>
          <button
            type="button"
            className="flex h-9 w-9 items-center justify-center rounded-full text-fg/80 transition-colors hover:bg-white/10 hover:text-fg"
            onClick={() => player.seek(time + props.frameStep)}
            aria-label="Step forward one frame"
            title="Step forward about one frame (.)"
          >
            <StepForwardIcon />
          </button>
          <div className="num ml-2 flex items-baseline gap-1.5" data-testid="clock">
            <span className="text-title font-medium text-fg">{formatTime(time)}</span>
            <span className="stage-long text-cap text-fg/55">/ {formatTime(duration)}</span>
          </div>
        </div>
        {/* Parts that do not fit wrap onto a second line, which is hidden: never half a word. */}
        <div
          data-testid="stage-status"
          className="stage-status num flex h-9 min-w-0 flex-wrap content-start items-center justify-end gap-x-2 overflow-hidden whitespace-nowrap px-1 text-cap *:flex *:h-9 *:items-center"
        >
          {channel === 'source' ? (
            <>
              <span className="gap-2 text-fg/85">
                <span className="h-1.5 w-1.5 rounded-full bg-fg/80" aria-hidden />
                Every frame
              </span>
              <span className="text-fg/50">
                {props.meta.width} × {props.meta.height}
                {props.meta.frameRate.fps ? `, ≈${Math.round(props.meta.frameRate.fps)} fps` : ''}
              </span>
              {props.meta.frameRate.method === 'pending' && (
                <span className="stage-long text-fg/35" data-testid="fps-pending">
                  Estimating frame rate…
                </span>
              )}
            </>
          ) : heldMain ? (
            <>
              <span className="text-fg">
                #{heldMain.index + 1} at {formatTime(heldMain.time)}
              </span>
              <span className="text-fg/60">{(time - heldMain.time).toFixed(3)} s old</span>
            </>
          ) : (
            <span className="text-fg/70">Waiting for the first sample</span>
          )}
        </div>
      </div>
    </div>
  );
}
