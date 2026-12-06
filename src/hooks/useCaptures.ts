import { useCallback, useEffect, useReducer, useRef } from 'react';
import { ExtractionError, type FrameCapture } from '../lib/video/extractor';
import type { FrameSource } from '../lib/video/pool';

export type CaptureState =
  | { status: 'pending' }
  | { status: 'ok'; capture: FrameCapture }
  | { status: 'failed'; error: string };

const PENDING: CaptureState = { status: 'pending' };
const MAX_CACHED = 96;
const keyOf = (t: number) => t.toFixed(6);

/**
 * Extracts frames for `times` at `maxDimension`, requested in order.
 * In-flight work is cancelled when the request changes; cached frames are
 * reused and their object URLs revoked on eviction and when the video changes.
 */
export function useCaptures(
  extractor: FrameSource | null,
  times: readonly number[],
  maxDimension: number,
): (time: number) => CaptureState {
  const cache = useRef(new Map<string, CaptureState>());
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const signature = times.map(keyOf).join(',');

  useEffect(() => {
    const store = cache.current;
    return () => {
      for (const v of store.values()) if (v.status === 'ok') URL.revokeObjectURL(v.capture.url);
      store.clear();
    };
  }, [extractor, maxDimension]);

  useEffect(() => {
    if (!extractor) return;
    const store = cache.current;
    const controller = new AbortController();
    const keys = signature ? signature.split(',') : [];
    const needed = new Set(keys);
    for (const [k, v] of store) {
      if (store.size <= MAX_CACHED) break;
      if (needed.has(k)) continue;
      if (v.status === 'ok') URL.revokeObjectURL(v.capture.url);
      store.delete(k);
    }
    // Asked for all at once, in order: the source decides how many run side by side. Each
    // frame is shown as soon as it is ready.
    for (const k of keys) {
      const existing = store.get(k);
      if (existing && existing.status !== 'pending') continue;
      extractor.capture(Number(k), maxDimension, controller.signal).then(
        (capture) => {
          if (controller.signal.aborted) return URL.revokeObjectURL(capture.url);
          store.set(k, { status: 'ok', capture });
          bump();
        },
        (error: unknown) => {
          if (
            controller.signal.aborted ||
            (error instanceof ExtractionError &&
              (error.code === 'aborted' || error.code === 'disposed'))
          ) {
            return;
          }
          store.set(k, {
            status: 'failed',
            error: error instanceof Error ? error.message : 'Extraction failed.',
          });
          bump();
        },
      );
    }
    return () => controller.abort();
  }, [extractor, signature, maxDimension]);

  return useCallback((time: number) => cache.current.get(keyOf(time)) ?? PENDING, []);
}
