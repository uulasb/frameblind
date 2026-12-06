import { describe, expect, it } from 'vitest';
import { pictureChangeReport } from './report';
import type { ChangeScan } from './scanner';
import { summarizeChange } from './summary';

const scan: ChangeScan = {
  status: 'cancelled',
  hold: null,
  rate: 4,
  rows: Array.from({ length: 20 }, (_, i) => ({
    from: i * 0.1,
    to: (i + 1) * 0.1,
    score: i === 5 ? 0.4 : 0.004,
  })),
  reachedSec: 2,
  endedAt: null,
  activeMs: 510.4,
  limitMs: 30_000,
  wallMs: 900,
  error: null,
};

describe('pictureChangeReport', () => {
  it('is null until the lane is added', () => {
    expect(pictureChangeReport({ ...scan, status: 'off' }, null)).toBeNull();
  });

  it('exports method, rate, threshold, frames, resolution, unscanned time and intervals', () => {
    const summary = summarizeChange(scan.rows, 4, scan.endedAt, {
      uniform: [{ index: 0, time: 3, baseIndex: 0, manual: false, algorithmTime: 3 }],
    });
    const r = pictureChangeReport(scan, summary)!;
    expect(r).toMatchObject({
      status: 'cancelled',
      playbackRate: 4,
      framesObserved: 21,
      comparisons: 20,
      temporalResolutionSec: { median: 0.1, max: 0.1 },
      threshold: { value: 0.02, k: 6, floor: 0.02 },
      reachedClipEnd: false,
      playingMs: 510,
      unscanned: [{ startSec: 2, endSec: 4 }],
      intervals: [{ startSec: 0.5, endSec: 0.6, peakScore: 0.4, hasTimestampInside: false }],
    });
    expect(r.method).toMatch(/requestVideoFrameCallback/);
    expect(r.intervals[0]!.lanesWithTimestampInside).toEqual([]);
  });
});
