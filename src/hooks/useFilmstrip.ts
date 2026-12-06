import { useEffect, useMemo, useState } from 'react';
import { roundTime } from '../lib/time';
import type { TimeView } from '../lib/timeView';
import type { FrameSource } from '../lib/video/pool';
import { useCaptures, type CaptureState } from './useCaptures';

export interface FilmTile {
  /** The stretch of the clip this tile stands for. */
  start: number;
  end: number;
  /** Where its picture was taken: the middle of the stretch. */
  time: number;
}

const MAX_TILES = 72;
const TILE_SIZE = 200;

/**
 * Context frames for the stretch of the clip on screen: one picture per tile width,
 * on a power-of-two time grid so that panning and small zooms reuse what is cached.
 * These pictures are context, drawn under a veil. They are not samples.
 */
export function useFilmstrip(
  extractor: FrameSource | null,
  view: TimeView,
  width: number,
  tileWidth: number,
  duration: number,
  /** False while the view is still moving: the request waits for it to settle. */
  settled = true,
): { tiles: FilmTile[]; getCapture: (time: number) => CaptureState } {
  const [stable, setStable] = useState(view);
  useEffect(() => {
    if (!settled) return;
    const timer = setTimeout(() => setStable(view), 120);
    return () => clearTimeout(timer);
  }, [view, settled]);

  const tiles = useMemo(() => {
    if (!(duration > 0) || width <= 0 || tileWidth <= 0 || stable.span <= 0) return [];
    const wanted = (stable.span * tileWidth) / width;
    let step = 2 ** Math.round(Math.log2(wanted));
    const first = (s: number) => Math.max(0, Math.floor(stable.start / s));
    const last = (s: number) =>
      Math.min(Math.ceil(duration / s), Math.ceil((stable.start + stable.span) / s));
    while (last(step) - first(step) > MAX_TILES) step *= 2;
    const out: FilmTile[] = [];
    for (let k = first(step); k < last(step); k++) {
      const start = k * step;
      const end = Math.min(duration, (k + 1) * step);
      if (end <= start) continue;
      out.push({ start, end, time: roundTime(Math.min(duration - 1e-3, (start + end) / 2)) });
    }
    return out;
  }, [stable, width, tileWidth, duration]);

  const times = useMemo(() => tiles.map((t) => t.time), [tiles]);
  const getCapture = useCaptures(extractor, times, TILE_SIZE);
  return { tiles, getCapture };
}
