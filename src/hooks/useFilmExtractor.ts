import { useEffect, useState } from 'react';
import { FrameExtractor } from '../lib/video/extractor';

/**
 * A second private decoder for the veiled film's context frames. Its seeks run beside the
 * sample extractor's instead of queueing behind them, so sampled frames are never delayed by
 * pictures that only give orientation.
 */
export function useFilmExtractor(
  url: string | null,
  /** Lets the decoder go after this long with nothing to draw. It reopens on the next request. */
  parkAfterMs: number | null = null,
): FrameExtractor | null {
  const [extractor, setExtractor] = useState<FrameExtractor | null>(null);
  useEffect(() => {
    setExtractor(null);
    if (!url) return;
    let alive = true;
    let opened: FrameExtractor | null = null;
    FrameExtractor.open(url)
      .then((x) => {
        opened = x;
        if (alive) setExtractor(x);
        else x.dispose();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      opened?.dispose();
    };
  }, [url]);
  useEffect(() => extractor?.parkWhenIdle(parkAfterMs), [extractor, parkAfterMs]);
  return extractor;
}
