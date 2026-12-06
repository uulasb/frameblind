import { STRATEGY_IDS } from '../sampling';
import { SCAN_METHOD, type ChangeScan } from './scanner';
import type { ChangeSummary } from './summary';
import { CHANGE_HEIGHT, CHANGE_WIDTH, COARSE_FACTOR, COARSE_MIN_SEC } from './track';

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** The picture change scan as exported, or null when the lane was never added. */
export function pictureChangeReport(scan: ChangeScan, summary: ChangeSummary | null) {
  if (scan.status === 'off' || !summary) return null;
  const t = summary.threshold;
  return {
    kind: 'image-level-change-measurement',
    status: scan.status,
    method: SCAN_METHOD,
    measure: `Mean absolute difference of Rec. 601 luma between consecutive presented frames, each reduced to ${CHANGE_WIDTH}×${CHANGE_HEIGHT}, scaled to 0..1.`,
    playbackRate: scan.rate,
    framesObserved: summary.framesObserved,
    comparisons: scan.rows.length,
    temporalResolutionSec: {
      median: summary.resolution.medianSec === null ? null : r6(summary.resolution.medianSec),
      max: summary.resolution.maxSec === null ? null : r6(summary.resolution.maxSec),
    },
    threshold: {
      value: r6(t.value),
      rule: 'max(floor, median + k * 1.4826 * medianAbsoluteDeviation) over this scan',
      median: r6(t.median),
      medianAbsoluteDeviation: r6(t.deviation),
      k: t.k,
      floor: t.floor,
    },
    scannedUntilSec: r6(scan.reachedSec),
    reachedClipEnd: scan.endedAt !== null,
    playingMs: Math.round(scan.activeMs),
    limitMs: Math.round(scan.limitMs),
    error: scan.error,
    unscanned: summary.unmeasured.map((s) => ({ startSec: r6(s.start), endSec: r6(s.end) })),
    coarse: {
      rule: `a comparison longer than max(${COARSE_MIN_SEC} s, ${COARSE_FACTOR} * median gap) stepped over frames not presented to the scan; it is not used for intervals or the threshold`,
      limitSec: summary.coarseLimitSec === null ? null : r6(summary.coarseLimitSec),
      spans: summary.coarse.map((s) => ({ startSec: r6(s.start), endSec: r6(s.end) })),
    },
    intervals: summary.intervals.map((i) => ({
      startSec: r6(i.start),
      endSec: r6(i.end),
      peakScore: r6(i.peak),
      lanesWithTimestampInside: STRATEGY_IDS.filter((id) => i.sampledBy.includes(id)),
      hasTimestampInside: i.sampledBy.length > 0,
    })),
    meaning:
      'Detected automatically from pixels and kept apart from the marked events. A high score says the picture changed between two decoded frames, not what changed or whether it matters. An interval with no timestamp inside was not sampled by any lane; it does not show that a model missed anything. Unscanned time is not low change, and a coarse span is measured but not localised.',
  };
}
