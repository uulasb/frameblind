import type { ReactNode } from 'react';
import type { CaptureState } from '../hooks/useCaptures';
import type { FilmTile } from '../hooks/useFilmstrip';
import type { EventInterval } from '../lib/coverage';
import { fractionOf, type TimeView } from '../lib/timeView';

/** What the timeline shares with every lane: the context frames of the stretch on screen. */
export interface FilmProps {
  tiles: FilmTile[];
  getTile: (time: number) => CaptureState;
}

export interface Slit {
  time: number;
  key: number;
  hot?: boolean;
  selected?: boolean;
  hit?: boolean;
}

interface Props extends FilmProps {
  top: number;
  height: number;
  width: number;
  view: TimeView;
  event: EventInterval | null;
  /** True when no slit falls inside the event: it is labelled with the headline's words. */
  missed: boolean;
  slits: Slit[];
  /** How far the playhead has run past the most recent sample. */
  held: { from: number; to: number; color: string } | null;
  transitionName?: string;
  labelTransitionName?: string;
  children?: ReactNode;
}

/**
 * The clip as it plays, under a veil. Unsampled time keeps its picture, frosted and dimmed,
 * so you can see that something happens in a gap. Each sampled timestamp cuts a slit of light.
 * Context frames are approximate seeks for orientation only; they are never samples.
 */
export function Film(props: Props) {
  const { top, height, width, view, event, tiles, getTile } = props;
  const x = (t: number) => fractionOf(view, t) * width;
  const pictures = (offset = 0) =>
    tiles.map((tile) => {
      const cap = getTile(tile.time);
      const left = x(tile.start) - offset;
      const w = x(tile.end) - x(tile.start);
      if (left + w < -offset - 2 || left > width + 2) return null;
      return (
        <div
          key={tile.start}
          className="absolute inset-y-0 overflow-hidden"
          style={{ left, width: w + 0.75 }}
        >
          {cap.status === 'pending' && <span className="film-pending absolute inset-0" />}
          {cap.status === 'ok' && (
            <img
              src={cap.capture.url}
              alt=""
              draggable={false}
              className="expose h-full w-full object-cover"
            />
          )}
        </div>
      );
    });

  const ev = event
    ? { left: x(event.start), width: Math.max(2, x(event.end) - x(event.start)) }
    : null;

  return (
    <div
      className="film pointer-events-none absolute inset-x-0 overflow-hidden rounded-[8px] bg-film"
      style={{ top, height, viewTransitionName: props.transitionName }}
      data-testid="film"
    >
      {/* The veil: picture kept, colour and light taken away. */}
      <div className="film-veiled absolute inset-0">{pictures()}</div>
      <div className="film-grain absolute inset-0" />

      {/* Inside the event the veil thins and the safelight shows what happened there. */}
      {ev && (
        <div
          className="absolute inset-y-0 overflow-hidden"
          style={{ left: ev.left, width: ev.width }}
          data-testid="film-event"
        >
          <div className="film-lit absolute inset-y-0 left-0" style={{ width, left: 0 }}>
            <div className="absolute inset-0" style={{ transform: `translateX(${-ev.left}px)` }}>
              {pictures()}
            </div>
          </div>
          <div className="absolute inset-0 bg-event/20 mix-blend-screen" />
          <div className="absolute inset-y-0 left-0 w-px bg-event" />
          <div className="absolute inset-y-0 right-0 w-px bg-event" />
        </div>
      )}

      {props.children}

      {props.held && (
        <div
          className="absolute bottom-0 h-[2px] rounded-full opacity-80"
          style={{
            left: Math.max(0, x(props.held.from)),
            width: Math.max(0, Math.min(width, x(props.held.to)) - Math.max(0, x(props.held.from))),
            background: props.held.color,
          }}
        />
      )}

      {/* Slits: the only places where the sampler let light through. */}
      {props.slits.map((s) => {
        const sx = x(s.time);
        if (sx < -8 || sx > width + 8) return null;
        const strong = s.hot || s.selected;
        return (
          <div
            key={s.key}
            className="absolute inset-y-0 left-0"
            style={{ transform: `translateX(${sx}px)` }}
          >
            <span
              className="absolute inset-y-0 -left-[7px] w-[14px]"
              style={{
                background:
                  'radial-gradient(closest-side, rgb(255 255 255 / 0.28), rgb(255 255 255 / 0))',
              }}
            />
            <span
              className="absolute inset-y-0"
              style={{
                left: strong ? -1.5 : -1,
                width: strong ? 3 : 2,
                background: s.hit ? 'var(--color-event)' : 'var(--color-light)',
                boxShadow: s.hit
                  ? '0 0 10px 1px color-mix(in srgb, var(--color-event) 75%, transparent)'
                  : '0 0 8px 0.5px rgb(255 255 255 / 0.55)',
              }}
            />
          </div>
        );
      })}

      {ev && props.missed && (
        <span
          className="absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-full bg-ground/80 px-2 text-cap font-medium leading-[1.55] text-event shadow-[0_0_0_1px_color-mix(in_srgb,var(--color-event)_35%,transparent)]"
          style={{ left: ev.left + ev.width / 2, viewTransitionName: props.labelTransitionName }}
          data-testid="no-sample"
        >
          no sample
        </span>
      )}
    </div>
  );
}
