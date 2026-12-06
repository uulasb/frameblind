import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { ExtractionError, type FrameCapture } from '../lib/video/extractor';
import type { FrameSource } from '../lib/video/pool';
import type { CaptureState } from './useCaptures';

const PENDING: CaptureState = { status: 'pending' };
const MAX_CACHED = 16;
const keyOf = (t: number) => t.toFixed(6);

/**
 * Extracts preview frames for a position that moves continuously, like a sample being dragged
 * along its lane.
 *
 * A drag produces a new position on every pointer move, far faster than a decoder can seek.
 * Extracting each one would keep both decoders busy with positions that are already stale, and
 * the samples still waiting would never start. So at most one preview is ever in flight: the
 * position asked for while it runs only replaces what the next one will be, and the positions
 * in between are never extracted. The frames that are extracted are kept briefly, so dragging
 * back over a position shows it again without another seek.
 */
export function usePreviewCapture(
  extractor: FrameSource | null,
  maxDimension: number,
): {
  /** Follows the position being dragged, or null when there is none. */
  setTime: (time: number | null) => void;
  get: (time: number) => CaptureState;
} {
  const cache = useRef(new Map<string, CaptureState>());
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const latest = useRef<number | null>(null);
  const flying = useRef(false);
  const generation = useRef(0);

  useEffect(() => {
    const store = cache.current;
    return () => {
      generation.current++;
      for (const v of store.values()) if (v.status === 'ok') URL.revokeObjectURL(v.capture.url);
      store.clear();
    };
  }, [extractor, maxDimension]);

  const api = useMemo(() => {
    const launch = () => {
      const time = latest.current;
      if (!extractor || time === null || flying.current) return;
      if (cache.current.get(keyOf(time))?.status === 'ok') return;
      const gen = generation.current;
      flying.current = true;
      extractor.capture(time, maxDimension).then(
        (capture: FrameCapture) => {
          flying.current = false;
          if (generation.current !== gen) return URL.revokeObjectURL(capture.url);
          const store = cache.current;
          if (store.size >= MAX_CACHED) {
            const oldest = store.keys().next().value;
            const evicted = oldest !== undefined ? store.get(oldest) : undefined;
            if (evicted?.status === 'ok') URL.revokeObjectURL(evicted.capture.url);
            if (oldest !== undefined) store.delete(oldest);
          }
          const replaced = store.get(keyOf(time));
          if (replaced?.status === 'ok') URL.revokeObjectURL(replaced.capture.url);
          store.set(keyOf(time), { status: 'ok', capture });
          bump();
          // The position moved while this one was extracted: only the newest matters now.
          if (latest.current !== null && latest.current !== time) launch();
        },
        (error: unknown) => {
          flying.current = false;
          if (generation.current !== gen) return;
          if (error instanceof ExtractionError && error.code === 'disposed') return;
          if (!(error instanceof ExtractionError && error.code === 'aborted')) {
            cache.current.set(keyOf(time), {
              status: 'failed',
              error: error instanceof Error ? error.message : 'Extraction failed.',
            });
          }
          if (latest.current !== null && latest.current !== time) launch();
          else bump();
        },
      );
    };
    return {
      setTime(time: number | null) {
        const unchanged = latest.current === time;
        latest.current = time;
        if (time !== null && !unchanged) launch();
      },
      get(time: number): CaptureState {
        return cache.current.get(keyOf(time)) ?? PENDING;
      },
    };
  }, [extractor, maxDimension]);

  return { setTime: api.setTime, get: useCallback((time: number) => api.get(time), [api]) };
}
