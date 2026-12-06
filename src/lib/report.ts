import { pictureChangeReport } from './change/report';
import type { ChangeScan } from './change/scanner';
import type { ChangeSummary } from './change/summary';
import { coverageAcrossBudgets } from './budgetCoverage';
import { eventCoverage, gapStats, sampledDurationFraction, type EventInterval } from './coverage';
import { byStart, eventsOverlap, type MarkedEvent } from './events';
import {
  algorithmTimes,
  countEntries,
  defaultConfigs,
  MAX_CUSTOM,
  parseCustom,
  planRate,
  resolveSeed,
  usesBudget,
  type CustomConfig,
  type RandomConfig,
  type RateConfig,
  type SamplingConfigs,
  type StrategyId,
  type UniformConfig,
} from './sampling';
import { laneIds, type LaneSamples } from './sampling/lanes';
import { isAtClipEnd, TIME_DECIMALS } from './time';
import type { PresentedTimeCheck } from './video/frameRate';
import type { VideoMeta } from './video/loadVideo';
import { adapters } from './xray/adapters';
import { computePatchGeometry, type ResizeMode } from './xray/patchGeometry';

export const REPORT_SCHEMA = 'frameblind.report/v1';
export const TOOL_VERSION = '0.1.0';

/** What the browser reported when a requested timestamp was extracted, if it was. */
export interface ExtractionRecord {
  status: 'ok' | 'failed' | 'not-extracted';
  /** `video.currentTime` after the seek settled. */
  reportedSec: number | null;
  /** `mediaTime` the browser reported for the presented frame (requestVideoFrameCallback). */
  mediaTimeSec: number | null;
  error?: string;
}

/** What `presentedFrameSec` means for each outcome of the presented-time check. */
export const PRESENTED_TIME_MEANING: Record<PresentedTimeCheck, string> = {
  frame:
    "This browser reported the presented frame's own timestamp when probed between two played frames, so presentedFrameSec is that timestamp.",
  requested:
    "This browser reported the requested time in place of the presented frame's timestamp when probed, so the presented frame is not observable and presentedFrameSec is null.",
  inconsistent:
    "This browser's reported times matched neither the presented frame nor the request when probed, so presentedFrameSec is null.",
  unchecked:
    'The reported times could not be checked against played frames, so presentedFrameSec is null.',
  pending: 'The check had not finished when the report was made, so presentedFrameSec is null.',
};

export interface ReportInput {
  video: VideoMeta;
  budget: number;
  active: StrategyId;
  uniform: UniformConfig;
  random: RandomConfig;
  rate?: RateConfig;
  custom?: CustomConfig;
  /** Samples of the strategies on the timeline; only these are reported. */
  samples: LaneSamples;
  /** Every marked event. They are reported in time order. */
  events: readonly MarkedEvent[];
  /** The id of the event the workspace had active, if any. */
  activeEvent?: string | null;
  xray: {
    adapterId: string;
    targetWidth: number;
    targetHeight: number;
    patchSize: number;
    resizeMode: ResizeMode;
  };
  extraction?: (requestedSec: number) => ExtractionRecord;
  /** The picture change scan, when its lane was added. */
  pictureChange?: { scan: ChangeScan; summary: ChangeSummary | null };
  generatedAt?: Date;
}

export const LIMITATIONS = [
  `Timestamps are seconds rounded to ${TIME_DECIMALS} decimal places (1 microsecond).`,
  'Requested timestamps are the timestamps in effect: exact outputs of the sampling algorithm, except where manuallyReplaced is true. Such a sample was moved by hand to requestedSec, and algorithmSec keeps what the algorithm produced. Intervals and coverage use requestedSec. They are not frame indices.',
  'Frames are extracted by seeking an HTMLVideoElement. Browser seeking is not guaranteed to be frame-accurate, so the extracted image may come from a neighbouring frame.',
  'reportedSec is video.currentTime after the seek. mediaTimeSec is what requestVideoFrameCallback reported for the presented frame; some browsers report the requested time there. presentedFrameSec repeats mediaTimeSec only when video.presentedFrameTime.check is "frame", and is null otherwise. None of them is a verified decode of an exact source frame.',
  'A requested timestamp equal to the clip duration (atClipEnd) is kept as requested. The browser can only present the last frame there, so reportedSec and mediaTimeSec can be earlier than requestedSec.',
  'The frame rate is estimated from the spacing of frames presented during a short playback, not read from container metadata. It can be wrong for variable-frame-rate video.',
  'Temporal sampling coverage only states whether sampled timestamps fall inside a manually annotated interval. It does not indicate that any model recognised or understood the event.',
  'Events are judged independently. They may overlap or nest; overlapsWith lists the indices of events that share time with each one, and a timestamp inside several events counts for each of them.',
  'A fixed-rate strategy requests t_i = i / fps for every i with 0 <= t_i < duration. When that is more timestamps than the frame budget, overCap "spread" keeps budget grid points evenly spaced in index over the whole grid (index round(k * (n - 1) / (budget - 1))), and "first" keeps the first budget grid points.',
  'A custom list is the input text, kept verbatim, read in the given unit and rounded to 1 microsecond. Unreadable, negative and beyond-the-end values are excluded, never clamped; duplicates keep their first occurrence; the rest are sorted. Every excluded entry is listed with its line or item. The frame budget does not apply to it.',
  'The picture change track, when present, is measured during muted playback at playbackRate on a separate video element. At 4x the browser skips frames, so temporalResolutionSec is coarser than the frame period; changes shorter than it can be missed or merged. Its threshold adapts to each scan, so scores and intervals from different rates or clips are not directly comparable.',
  'Patch geometry is a simulation of a generic square patch grid. It is not the visual token count of any specific model.',
] as const;

function configsOf(input: ReportInput): SamplingConfigs {
  const d = defaultConfigs();
  return {
    uniform: input.uniform,
    random: input.random,
    rate: input.rate ?? d.rate,
    custom: input.custom ?? d.custom,
  };
}

/** What made a strategy's timestamps, with every normalisation spelled out. */
function strategyConfig(input: ReportInput, id: StrategyId): Record<string, unknown> {
  const c = configsOf(input);
  const duration = input.video.duration;
  switch (id) {
    case 'uniform':
      return { endpoints: c.uniform.endpoints };
    case 'random':
      return {
        seedInput: c.random.seed,
        seed: resolveSeed(c.random.seed),
        generator: 'mulberry32',
        distribution: 'independent continuous uniform over [0, duration)',
      };
    case 'rate': {
      const plan = planRate({ duration, budget: input.budget }, c.rate);
      return {
        fps: c.rate.fps,
        grid: 't_i = i / fps, 0 <= t_i < duration',
        gridCount: plan.gridCount,
        frameCap: input.budget,
        capped: plan.capped,
        overCap: c.rate.overCap,
        gridIndices: plan.gridIndices,
      };
    }
    case 'custom': {
      const parse = parseCustom(c.custom.raw, c.custom.unit, duration);
      const counts = countEntries(parse);
      return {
        source: c.custom.source ?? 'pasted',
        unit: c.custom.unit === 'ms' ? 'milliseconds' : 'seconds',
        format: parse.format,
        field: parse.field,
        input: c.custom.raw,
        budgetApplies: false,
        normalization: {
          entriesRead: counts.read,
          timestampsUsed: counts.used,
          maxUsed: MAX_CUSTOM,
          sorted: parse.reordered,
          roundedToMicroseconds: parse.rounded,
          error: parse.error,
          warnings: parse.warnings,
          excluded: parse.entries
            .filter((e) => e.status !== 'ok')
            .map((e) => ({
              [parse.positionKind]: e.position,
              text: e.text,
              reason: e.status,
              ...(e.duplicateOf !== undefined
                ? { duplicateOf: { [parse.positionKind]: e.duplicateOf } }
                : {}),
            })),
        },
      };
    }
  }
}

function strategyBlock(input: ReportInput, id: StrategyId) {
  const config = strategyConfig(input, id);
  const samples = input.samples[id]!;
  const times = samples.map((s) => s.time);
  const stats = gapStats(times, input.video.duration);
  const extract =
    input.extraction ??
    ((): ExtractionRecord => ({
      status: 'not-extracted',
      reportedSec: null,
      mediaTimeSec: null,
    }));
  const verified = input.video.frameRate.presentedTime === 'frame';
  const record = (t: number) => {
    const r = extract(t);
    return {
      status: r.status,
      reportedSec: r.reportedSec,
      mediaTimeSec: r.mediaTimeSec,
      presentedFrameSec: verified ? r.mediaTimeSec : null,
      ...(r.error !== undefined && { error: r.error }),
    };
  };
  return {
    algorithm: id,
    config,
    budget: input.budget,
    requestedTimestampsSec: times,
    manuallyReplacedCount: samples.filter((s) => s.manual).length,
    samples: samples.map((s) => ({
      index: s.index,
      requestedSec: s.time,
      manuallyReplaced: s.manual,
      algorithmSec: s.algorithmTime,
      ...(isAtClipEnd(s.time, input.video.duration) && { atClipEnd: true }),
      extraction: record(s.time),
    })),
    intervalsSec: stats.intervals,
    intervalStats: {
      meanSec: stats.meanInterval,
      minSec: stats.minInterval,
      maxSec: stats.maxInterval,
    },
    largestUnsampledSegment: stats.largest
      ? {
          startSec: stats.largest.start,
          endSec: stats.largest.end,
          lengthSec: stats.largest.length,
        }
      : null,
  };
}

/**
 * The algorithm's coverage of the event at every budget; hand-moved samples play no part. Null
 * for a strategy the budget does not change.
 */
function acrossBudgets(input: ReportInput, id: StrategyId, event: EventInterval) {
  if (!usesBudget(id)) return null;
  const duration = input.video.duration;
  const configs = configsOf(input);
  const cells = coverageAcrossBudgets(
    (budget) => algorithmTimes(id, { duration, budget }, configs),
    event,
  )!;
  return {
    basis: 'algorithm output at each budget, hand-moved samples excluded',
    budgets: cells.map((c) => c.budget),
    timestampsInside: cells.map((c) => c.timestampsInside),
  };
}

export function buildReport(input: ReportInput) {
  const { video, xray } = input;
  const events = byStart(input.events);
  const period = video.frameRate.framePeriod;
  const geometry = computePatchGeometry({
    sourceWidth: video.width,
    sourceHeight: video.height,
    ...xray,
  });
  const adapter = adapters.find((a) => a.id === xray.adapterId);
  const ids = laneIds(input.samples);
  const strategies = Object.fromEntries(ids.map((id) => [id, strategyBlock(input, id)])) as Record<
    string,
    ReturnType<typeof strategyBlock>
  >;

  return {
    schema: REPORT_SCHEMA,
    tool: { name: 'Frameblind', version: TOOL_VERSION },
    generatedAt: (input.generatedAt ?? new Date()).toISOString(),
    video: {
      fileName: video.fileName,
      sizeBytes: video.sizeBytes,
      mimeType: video.mimeType || null,
      durationSec: video.duration,
      width: video.width,
      height: video.height,
      frameRate: {
        estimatedFps: video.frameRate.fps,
        estimatedFramePeriodSec: period,
        method: video.frameRate.method,
        framesObserved: video.frameRate.framesObserved,
      },
      presentedFrameTime: {
        check: video.frameRate.presentedTime,
        meaning: PRESENTED_TIME_MEANING[video.frameRate.presentedTime],
      },
      embedded: false,
    },
    sampling: { activeStrategy: input.active, budget: input.budget, lanes: ids, strategies },
    events: events.map((e, index) => ({
      index,
      label: e.label,
      startSec: e.start,
      endSec: e.end,
      active: e.id === input.activeEvent,
      overlapsWith: events.flatMap((o, j) => (j !== index && eventsOverlap(e, o) ? [j] : [])),
    })),
    temporalSamplingCoverage: {
      definition:
        'A strategy has temporal sampling coverage of an event when at least one requested timestamp t satisfies startSec <= t < endSec. The interval is half-open: a timestamp exactly at endSec is outside. An event with endSec equal to startSec has no duration and gets no coverage entry.',
      perStrategy: Object.fromEntries(
        ids.map((id) => {
          const times = input.samples[id]!.map((s) => s.time);
          return [
            id,
            {
              sampledDurationFractionUpperBound: sampledDurationFraction(
                times.length,
                video.duration,
                period,
              ),
              events: events.flatMap((event, eventIndex) => {
                const cov = eventCoverage(times, event);
                if (!cov) return [];
                return {
                  eventIndex,
                  label: event.label,
                  eventDurationSec: cov.eventDuration,
                  timestampsInside: cov.insideCount,
                  insideSampleIndices: cov.insideIndices,
                  hasTimestampInside: cov.hasTimestampInside,
                  nearestSampleIndex: cov.nearestIndex,
                  nearestSampleDistanceSec: cov.nearestDistance,
                  acrossBudgets: acrossBudgets(input, id, event),
                };
              }),
            },
          ];
        }),
      ) as Record<string, unknown>,
    },
    pictureChange: input.pictureChange
      ? pictureChangeReport(input.pictureChange.scan, input.pictureChange.summary)
      : null,
    tokenXRay: {
      kind: 'patch-geometry-simulation',
      adapter: { id: xray.adapterId, kind: adapter?.kind ?? 'geometry-simulation' },
      config: {
        sourceWidth: video.width,
        sourceHeight: video.height,
        targetWidth: xray.targetWidth,
        targetHeight: xray.targetHeight,
        patchSize: xray.patchSize,
        resizeMode: xray.resizeMode,
      },
      result: {
        valid: geometry.valid,
        cols: geometry.cols,
        rows: geometry.rows,
        patchesPerFrame: geometry.patchCount,
        remainderPx: { x: geometry.remainderX, y: geometry.remainderY },
        patchesAcrossSampledFrames:
          geometry.patchCount * (input.samples[input.active]?.length ?? input.budget),
      },
      disclaimer: 'Geometric patch counts only. Not the visual token count of any specific model.',
    },
    notes: { timestampUnit: 'seconds', timestampDecimals: TIME_DECIMALS, limitations: LIMITATIONS },
  };
}

export type Report = ReturnType<typeof buildReport>;

export function reportFileName(videoName: string): string {
  const stem = videoName.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_') || 'video';
  return `${stem}.frameblind-report.json`;
}

export function downloadJson(data: unknown, fileName: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
