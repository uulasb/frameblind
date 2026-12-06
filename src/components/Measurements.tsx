import { laneIds, laneOf, type LaneSamples } from '../lib/sampling/lanes';
import type { CaptureState } from '../hooks/useCaptures';
import { eventCoverage, gapStats, hasDuration, sampledDurationFraction } from '../lib/coverage';
import { formatRate, planRate, resolveSeed, type StrategyId } from '../lib/sampling';
import type { Sample } from '../lib/sampling/overrides';
import type { PresentedTimeCheck } from '../lib/video/frameRate';
import type { VideoMeta } from '../lib/video/loadVideo';
import { activeEventOf, type State } from '../state/store';
import { CloseIcon, StrategyGlyph } from './icons';
import { STRATEGY_META } from './strategyMeta';
import { isAtClipEnd } from '../lib/time';
import { Note, Quantity, Row, Section } from './ui';
import { SCAN_METHOD, type ChangeScan } from '../lib/change/scanner';
import type { ChangeSummary } from '../lib/change/summary';
import { scanStatus } from './ChangeLane';

interface Props {
  state: State;
  samples: LaneSamples;
  meta: VideoMeta;
  selected: { strategy: StrategyId; sample: Sample; count: number } | null;
  capture: CaptureState;
  /** The picture change scan, when its lane was added. */
  pictureChange?: { scan: ChangeScan; summary: ChangeSummary | null } | null;
  onClose: () => void;
}

const sec = (v: number | null | undefined) => (v == null ? 'none' : `${v.toFixed(3)} s`);
const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 1000).toFixed(1)} ms`;
const bytes = (n: number) =>
  n < 1024 * 1024
    ? `${(n / 1024).toFixed(0)} kB`
    : `${(n / 1024 / 1024).toFixed(n < 100 * 1024 * 1024 ? 1 : 0)} MB`;

/** How the presented frame time is shown for each outcome of the browser check. */
const PRESENTED: Record<PresentedTimeCheck, { value: string; note: string | null }> = {
  frame: { value: 'reported, checked', note: null },
  requested: {
    value: 'not observable',
    note: "This browser reports the requested time in place of the presented frame's timestamp, so which frame it drew cannot be measured here.",
  },
  inconsistent: {
    value: 'not verified',
    note: "This browser's reported times matched neither the frames it played nor the request, so they are not shown as measurements.",
  },
  unchecked: {
    value: 'not verified',
    note: 'The reported times could not be checked against played frames, so they are not shown as measurements.',
  },
  pending: { value: 'checking…', note: null },
};

/** How a strategy's timestamps are made, as a formula over duration D and budget N. */
function formula(id: StrategyId, state: State, duration: number): string {
  switch (id) {
    case 'uniform':
      return state.uniform.endpoints === 'midpoint'
        ? 't_i = (i + 0.5) · D / N'
        : 't_i = i · D / (N − 1)';
    case 'random':
      return `mulberry32(${resolveSeed(state.random.seed)}), N draws on [0, D), sorted`;
    case 'rate': {
      const plan = planRate({ duration, budget: state.budget }, state.rate);
      const grid = `t_i = i / ${formatRate(state.rate.fps)}, 0 ≤ t_i < D`;
      if (!plan.capped) return `${grid}: ${plan.gridCount} frames`;
      return `${grid}: ${plan.gridCount} frames, ${
        state.rate.overCap === 'spread' ? 'N spread over them' : 'first N kept'
      }`;
    }
    case 'custom':
      return `listed timestamps, ${state.custom.unit === 'ms' ? 'ms ÷ 1000' : 'seconds'}, sorted`;
  }
}

/** Everything numeric that the timeline shows as a picture, for people who want the figures. */
export function Measurements({
  state,
  samples,
  meta,
  selected,
  capture,
  pictureChange,
  onClose,
}: Props) {
  const duration = meta.duration;
  const framePeriod = meta.frameRate.framePeriod;
  const unmeasured = meta.frameRate.method === 'pending' ? 'estimating…' : 'could not be measured';
  const presented = PRESENTED[meta.frameRate.presentedTime];
  const event = activeEventOf(state);
  const ids = laneIds(samples);
  const stats = ids.map((id) => {
    const times = laneOf(samples, id).map((s) => s.time);
    return {
      id,
      gaps: gapStats(times, duration),
      cov: event ? eventCoverage(times, event) : null,
    };
  });
  const uniform = samples.uniform;
  const random = samples.random;
  const paired =
    uniform && random && uniform.length === random.length && uniform.length > 0
      ? uniform.reduce((sum, s, i) => sum + Math.abs(s.time - random[i]!.time), 0) / uniform.length
      : null;
  const rows: { k: string; title: string; v: (s: (typeof stats)[number]) => string }[] = [
    {
      k: 'Mean spacing',
      title: 'Mean distance between consecutive samples',
      v: (s) => sec(s.gaps.meanInterval),
    },
    {
      k: 'Min spacing',
      title: 'Smallest distance between consecutive samples',
      v: (s) => sec(s.gaps.minInterval),
    },
    {
      k: 'Max spacing',
      title: 'Largest distance between consecutive samples',
      v: (s) => sec(s.gaps.maxInterval),
    },
    {
      k: 'Largest unsampled',
      title: 'Longest stretch with no sampled timestamp, including the start and end of the clip',
      v: (s) => sec(s.gaps.largest?.length),
    },
  ];
  if (event && hasDuration(event)) {
    rows.push({
      k: 'Timestamps in event',
      title: 'Sampled timestamps inside the annotated interval',
      v: (s) => `${s.cov!.insideCount} of ${laneOf(samples, s.id).length}`,
    });
  }
  const fraction = sampledDurationFraction(state.budget, duration, framePeriod);
  const ok = capture.status === 'ok' ? capture.capture : null;
  const sample = selected?.sample;
  const siblings = selected ? laneOf(samples, selected.strategy) : [];
  const prev = sample ? siblings[sample.index - 1] : undefined;
  const next = sample ? siblings[sample.index + 1] : undefined;

  return (
    <aside
      aria-label="Measurements"
      className="drawer panel thin-scroll divide-y divide-white/[0.06] overflow-y-auto px-5 pb-5"
      data-testid="measurements"
    >
      <div className="sticky top-0 z-10 -mx-5 mb-1 flex h-14 items-center justify-between !border-0 bg-panel/95 px-5 backdrop-blur">
        <h2 className="text-title font-semibold">Measurements</h2>
        <button
          type="button"
          className="btn btn-quiet btn-icon -mr-2"
          aria-label="Close measurements"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>

      <Section title={`Spacing at ${state.budget} frames`}>
        <table className="ledger w-full" data-testid="compare-table">
          <thead>
            <tr>
              <th scope="col">
                <span className="sr-only">Metric</span>
              </th>
              {ids.map((id) => (
                <th key={id} scope="col" className="w-[88px] pb-1.5 text-right font-medium text-fg">
                  <span className="inline-flex items-center gap-1.5">
                    <StrategyGlyph id={id} color={STRATEGY_META[id].color} size={12} />
                    {STRATEGY_META[id].short}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.k} title={r.title}>
                <th scope="row" className="py-1.5 text-left font-normal text-muted">
                  {r.k}
                </th>
                {stats.map((s) => (
                  <td key={s.id} className="num py-1.5 text-right">
                    <Quantity>{r.v(s)}</Quantity>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {paired !== null && (
          <Note className="mt-3">
            Paired samples differ by <span className="num text-fg">{paired.toFixed(3)} s</span> on
            average (k-th uniform against k-th random timestamp).
          </Note>
        )}
        <div className="formula num mt-3 flex flex-col" data-testid="formulas">
          {ids.map((id) => (
            <span key={id} className="flex items-center gap-2">
              <StrategyGlyph id={id} color={STRATEGY_META[id].color} size={12} />
              {formula(id, state, duration)}
            </span>
          ))}
        </div>
      </Section>

      {selected && sample && (
        <Section
          title={`${STRATEGY_META[selected.strategy].label} #${sample.index + 1} of ${selected.count}`}
        >
          <dl>
            <Row k="Requested timestamp" title="Exact output of the sampling algorithm">
              {sample.time.toFixed(6)} s
            </Row>
            <Row k="Browser seek position" title="video.currentTime after the seek settled">
              {ok ? `${ok.reported.toFixed(6)} s` : 'pending'}
            </Row>
            <Row
              k="Presented frame time"
              title="Timestamp of the frame the browser presented (requestVideoFrameCallback mediaTime), shown only where this browser was checked to report it"
            >
              {!ok
                ? 'pending'
                : meta.frameRate.presentedTime !== 'frame'
                  ? presented.value
                  : ok.presented === null
                    ? 'not reported'
                    : `${ok.presented.toFixed(6)} s`}
            </Row>
            <Row k="Presented − requested">
              {ok && meta.frameRate.presentedTime === 'frame' && ok.presented !== null
                ? signed(ok.presented - sample.time)
                : 'unknown'}
            </Row>
            <Row k="Since previous sample">
              {prev ? `${(sample.time - prev.time).toFixed(3)} s` : 'first sample'}
            </Row>
            <Row k="Until next sample">
              {next ? `${(next.time - sample.time).toFixed(3)} s` : 'last sample'}
            </Row>
            {sample.manual && (
              <Row k="Algorithm timestamp">{sample.algorithmTime.toFixed(6)} s</Row>
            )}
            <Row k="Extracted size">{ok ? `${ok.width} × ${ok.height}` : 'pending'}</Row>
          </dl>
          {isAtClipEnd(sample.time, duration) && (
            <div data-testid="at-end-note">
              <Note className="mt-2">
                Requested at the clip’s exact end. Nothing plays after it, so the browser shows the
                last frame it can present, and its seek position and frame time can be earlier. The
                requested timestamp is kept as is.
              </Note>
            </div>
          )}
          {presented.note && (
            <div data-testid="presented-note">
              <Note className="mt-2">{presented.note}</Note>
            </div>
          )}
          <Note className="mt-2">
            The image is what this browser drew after seeking to the requested timestamp. Browser
            seeking is not frame-accurate, so treat it as an approximate thumbnail and not a
            verified decode of an exact source frame.
          </Note>
        </Section>
      )}

      {pictureChange && <PictureChangeSection {...pictureChange} duration={duration} />}

      <Section title="Still frames against continuous video">
        {fraction !== null && (
          <p className="num mb-2 flex items-baseline gap-2">
            <span className="text-readout font-medium text-fg">{(fraction * 100).toFixed(2)}%</span>
            <span className="text-cap text-muted">of the clip, at most, is sampled</span>
          </p>
        )}
        <div className="relative h-1.5 overflow-hidden rounded-full bg-film" aria-hidden>
          <div
            className="absolute inset-y-0 left-0 bg-fg"
            style={{ width: `${Math.max(0.6, (fraction ?? 0) * 100)}%` }}
          />
        </div>
        <Note className="mt-2">
          {fraction === null ? (
            <>
              {state.budget} sampled timestamps are {state.budget} instants out of{' '}
              {duration.toFixed(2)} s of continuous video.
            </>
          ) : (
            <>
              {state.budget} still frames at ≈{(framePeriod! * 1000).toFixed(1)} ms each stand for
              at most <span className="num text-fg">{(fraction * 100).toFixed(2)}%</span> of the{' '}
              {duration.toFixed(2)} s clip. Everything between them is not sampled.
            </>
          )}
        </Note>
      </Section>

      <Section title="Video">
        <dl>
          <Row k="File">
            <span className="block max-w-[190px] truncate" title={meta.fileName}>
              {meta.fileName}
            </span>
          </Row>
          <Row k="Duration">{duration.toFixed(3)} s</Row>
          <Row k="Dimensions">
            {meta.width} × {meta.height}
          </Row>
          <Row k="Type">{meta.mimeType || 'unknown'}</Row>
          <Row k="Size">{bytes(meta.sizeBytes)}</Row>
          <Row
            k="Frame rate"
            title="Estimated from the spacing of frames presented during a short playback. Not container metadata."
          >
            {meta.frameRate.fps ? `≈ ${meta.frameRate.fps.toFixed(2)} fps, measured` : unmeasured}
          </Row>
          <Row
            k="Presented frame times"
            title="Checked by seeking between two frames played during a short playback: does the browser report the frame's own timestamp?"
          >
            {presented.value}
          </Row>
          <Row k="Frames, estimated">
            {meta.frameRate.fps ? `≈ ${Math.round(duration * meta.frameRate.fps)}` : unmeasured}
          </Row>
        </dl>
        <Note className="mt-2">
          Decoded by this browser tab. Nothing is uploaded: no account, no API key, no telemetry.
        </Note>
      </Section>
    </aside>
  );
}

function PictureChangeSection({
  scan,
  summary,
  duration,
}: {
  scan: ChangeScan;
  summary: ChangeSummary | null;
  duration: number;
}) {
  const unscanned = summary?.unmeasured.reduce((sum, s) => sum + s.end - s.start, 0) ?? duration;
  const scanned = duration > 0 ? Math.max(0, 1 - unscanned / duration) : 0;
  const res = summary?.resolution;
  const coarse = summary?.coarse.reduce((sum, s) => sum + s.end - s.start, 0) ?? 0;
  const none = summary?.intervals.filter((i) => i.sampledBy.length === 0).length ?? 0;
  return (
    <Section title="Picture change">
      <dl data-testid="measure-picture-change">
        <Row k="Method" title={SCAN_METHOD}>
          playback, frame callbacks
        </Row>
        <Row k="Playback rate">{scan.rate}×</Row>
        <Row k="Status">{scanStatus(scan, duration)}</Row>
        <Row k="Frames observed">{summary?.framesObserved ?? 0}</Row>
        <Row
          k="Temporal resolution"
          title="Time between consecutive measured frames: the median, and the largest gap."
        >
          {res?.medianSec == null
            ? 'none yet'
            : `${sec(res.medianSec)} median, ${sec(res.maxSec)} largest`}
        </Row>
        <Row
          k="Threshold"
          title="max(0.02, median + 6 × 1.4826 × median absolute deviation) of this scan's scores"
        >
          {summary && scan.rows.length ? summary.threshold.value.toFixed(3) : 'none yet'}
        </Row>
        <Row k="Scanned">{(scanned * 100).toFixed(1)}% of the clip</Row>
        <Row
          k="Coarse"
          title="Comparisons that stepped over frames the browser did not present to the scan, longer than max(0.25 s, 4 × the median gap). Measured, but a change inside cannot be placed, so they make no interval."
        >
          {coarse > 0 ? `${sec(coarse)} in ${summary!.coarse.length} spans` : 'none'}
        </Row>
        <Row k="Above threshold">
          {summary?.intervals.length ?? 0} intervals, {none} with no timestamp inside
        </Row>
      </dl>
      <Note className="mt-2">
        Mean absolute luma difference between consecutive frames at 96 × 54, from 0 to 1. It
        measures pixels, not content. Hatched time on the lane is not scanned, which is not the same
        as low change. Finely striped time is scanned too coarsely to place a change.
      </Note>
    </Section>
  );
}
