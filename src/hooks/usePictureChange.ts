import { useCallback, useEffect, useRef, useState } from 'react';
import {
  scanLimitMs,
  scanPictureChange,
  type ChangeScan,
  type ScanHold,
  type ScanRate,
} from '../lib/change/scanner';

export type PictureChange = ChangeScan;

const OFF: PictureChange = {
  status: 'off',
  hold: null,
  rate: 4,
  rows: [],
  reachedSec: 0,
  endedAt: null,
  activeMs: 0,
  limitMs: 0,
  wallMs: 0,
  error: null,
};

export interface PictureChangeControls {
  scan: (rate: ScanRate) => void;
  cancel: () => void;
  off: () => void;
}

/**
 * The picture change scan of one document. It plays on its own decoder, only after the user asks,
 * and holds while `hold` gives a reason: frame extraction waiting, or the document in the back.
 */
export function usePictureChange(
  url: string,
  duration: number,
  hold: () => ScanHold,
  /** A finished scan restored from a project. */
  restored: PictureChange | null = null,
): [PictureChange, PictureChangeControls] {
  const [track, setTrack] = useState<PictureChange>(() => restored ?? OFF);
  const run = useRef<AbortController | null>(null);
  const holdRef = useRef(hold);
  holdRef.current = hold;

  const stop = useCallback(() => {
    run.current?.abort();
    run.current = null;
  }, []);

  const scan = useCallback(
    (rate: ScanRate) => {
      stop();
      const ctl = new AbortController();
      run.current = ctl;
      const started = performance.now();
      const limitMs = scanLimitMs(duration, rate);
      setTrack({ ...OFF, status: 'scanning', rate, limitMs });
      void scanPictureChange(url, {
        rate,
        signal: ctl.signal,
        hold: () => holdRef.current(),
        onProgress: (p) => {
          if (run.current !== ctl) return;
          setTrack((t) => ({
            ...t,
            hold: p.hold,
            reachedSec: p.reachedSec,
            activeMs: p.activeMs,
            wallMs: performance.now() - started,
            rows: p.rows.length === t.rows.length ? t.rows : p.rows.slice(),
          }));
        },
      }).then((r) => {
        if (run.current !== ctl) return;
        run.current = null;
        setTrack((t) =>
          t.status !== 'scanning'
            ? t
            : {
                ...t,
                status: r.end,
                hold: null,
                rows: r.rows.slice(),
                reachedSec: r.reachedSec,
                endedAt: r.endedAt,
                activeMs: r.activeMs,
                wallMs: performance.now() - started,
                error: r.error,
              },
        );
      });
    },
    [url, duration, stop],
  );

  const cancel = useCallback(() => run.current?.abort(), []);
  const off = useCallback(() => {
    stop();
    setTrack(OFF);
  }, [stop]);

  useEffect(() => () => run.current?.abort(), []);
  useEffect(() => stop, [url, stop]);

  return [track, { scan, cancel, off }];
}
