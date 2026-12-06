import { describe, expect, it } from 'vitest';
import { buildReport, reportFileName, REPORT_SCHEMA, type ReportInput } from './report';
import { rateStrategy, randomStrategy, uniformStrategy } from './sampling';
import { customStrategy } from './sampling/custom';
import { resolveSamples } from './sampling/overrides';

const duration = 12;
const budget = 8;
const input: ReportInput = {
  video: {
    fileName: 'clip one.webm',
    sizeBytes: 1234,
    mimeType: 'video/webm',
    duration,
    width: 640,
    height: 360,
    frameRate: {
      fps: 30,
      framePeriod: 1 / 30,
      framesObserved: 24,
      method: 'requestVideoFrameCallback',
      presentedTime: 'frame',
    },
  },
  budget,
  active: 'uniform',
  uniform: { endpoints: 'midpoint' },
  random: { seed: '42' },
  samples: {
    uniform: resolveSamples(
      uniformStrategy.sample({ duration, budget }, { endpoints: 'midpoint' }),
    ),
    random: resolveSamples(randomStrategy.sample({ duration, budget }, { seed: '42' }), [
      { baseIndex: 0, time: 7.5 },
    ]),
  },
  events: [{ id: 'event-1', label: 'Red flash', start: 7.3, end: 7.7 }],
  activeEvent: 'event-1',
  xray: {
    adapterId: 'generic-square-grid',
    targetWidth: 224,
    targetHeight: 224,
    patchSize: 16,
    resizeMode: 'stretch',
  },
  generatedAt: new Date('2026-01-01T00:00:00Z'),
};

describe('buildReport', () => {
  const report = buildReport(input);

  it('has the documented top-level structure', () => {
    expect(report.schema).toBe(REPORT_SCHEMA);
    expect(Object.keys(report)).toEqual([
      'schema',
      'tool',
      'generatedAt',
      'video',
      'sampling',
      'events',
      'temporalSamplingCoverage',
      'pictureChange',
      'tokenXRay',
      'notes',
    ]);
    expect(report.generatedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('describes the video without embedding it', () => {
    expect(report.video).toMatchObject({
      fileName: 'clip one.webm',
      durationSec: 12,
      width: 640,
      height: 360,
      embedded: false,
    });
    expect(JSON.stringify(report)).not.toMatch(/blob:|data:video/);
  });

  it('records both strategies with config, seed and requested timestamps', () => {
    const uniform = report.sampling.strategies.uniform!;
    const random = report.sampling.strategies.random!;
    expect(uniform.config).toEqual({ endpoints: 'midpoint' });
    expect(uniform.requestedTimestampsSec).toEqual([
      0.75, 2.25, 3.75, 5.25, 6.75, 8.25, 9.75, 11.25,
    ]);
    expect(random.config).toMatchObject({ seedInput: '42', seed: 42, generator: 'mulberry32' });
    expect(random.requestedTimestampsSec).toHaveLength(8);
    expect(uniform.samples[0]!.extraction.status).toBe('not-extracted');
  });

  it('marks manual replacements and keeps the algorithmic value', () => {
    const manual = report.sampling.strategies.random!.samples.filter((s) => s.manuallyReplaced);
    expect(manual).toHaveLength(1);
    expect(manual[0]!.requestedSec).toBe(7.5);
    expect(manual[0]!.algorithmSec).not.toBe(7.5);
  });

  it('counts manual replacements per strategy and does not call them algorithm output', () => {
    expect(report.sampling.strategies.random!.manuallyReplacedCount).toBe(1);
    expect(report.sampling.strategies.uniform!.manuallyReplacedCount).toBe(0);
    const text = report.notes.limitations.join(' ');
    expect(text).toMatch(/manuallyReplaced/);
    expect(text).not.toMatch(/Requested timestamps are exact outputs of the sampling algorithm\./);
  });

  it('includes event annotations and coverage per strategy', () => {
    expect(report.events).toEqual([
      { index: 0, label: 'Red flash', startSec: 7.3, endSec: 7.7, active: true, overlapsWith: [] },
    ]);
    const cov = report.temporalSamplingCoverage.perStrategy as Record<string, any>;
    expect(cov.uniform.events[0]).toMatchObject({ timestampsInside: 0, hasTimestampInside: false });
    expect(cov.random.events[0]).toMatchObject({ hasTimestampInside: true });
    expect(cov.uniform.sampledDurationFractionUpperBound).toBeCloseTo(8 / 360, 9);
  });

  it('includes patch geometry labelled as a simulation', () => {
    expect(report.tokenXRay.kind).toBe('patch-geometry-simulation');
    expect(report.tokenXRay.result).toMatchObject({
      cols: 14,
      rows: 14,
      patchesPerFrame: 196,
      patchesAcrossSampledFrames: 1568,
    });
    expect(report.tokenXRay.disclaimer).toMatch(/Not the visual token count/);
  });

  it('passes extraction records through', () => {
    const r = buildReport({
      ...input,
      extraction: (t) => ({ status: 'ok', reportedSec: t, mediaTimeSec: 0.7333 }),
    });
    expect(r.sampling.strategies.uniform!.samples[0]!.extraction).toEqual({
      status: 'ok',
      reportedSec: 0.75,
      mediaTimeSec: 0.7333,
      presentedFrameSec: 0.7333,
    });
    expect(r.video.presentedFrameTime.check).toBe('frame');
  });

  it('gives the algorithm coverage at every budget, ignoring samples moved by hand', () => {
    const cov = report.temporalSamplingCoverage.perStrategy as Record<string, any>;
    const random = cov.random.events[0].acrossBudgets;
    expect(random.budgets).toEqual(Array.from({ length: 31 }, (_, i) => i + 2));
    // Seed 42 puts #6 at 7.497 s at 8 frames, though this report moved #1 by hand to 7.5 s.
    expect(random.timestampsInside[8 - 2]).toBe(1);
    expect(cov.uniform.events[0].acrossBudgets.timestampsInside[8 - 2]).toBe(0);
  });

  it.each(['requested', 'inconsistent', 'unchecked', 'pending'] as const)(
    'gives no presented frame time when the check is %s',
    (check) => {
      const r = buildReport({
        ...input,
        video: { ...input.video, frameRate: { ...input.video.frameRate, presentedTime: check } },
        extraction: (t) => ({ status: 'ok', reportedSec: t, mediaTimeSec: t }),
      });
      for (const s of r.sampling.strategies.uniform!.samples) {
        expect(s.extraction.presentedFrameSec).toBeNull();
        expect(s.extraction.mediaTimeSec).toBe(s.requestedSec);
      }
      expect(r.video.presentedFrameTime).toMatchObject({ check });
      expect(r.video.presentedFrameTime.meaning).toMatch(/presentedFrameSec is null/);
    },
  );

  it('states the half-open interval convention in the coverage definition', () => {
    expect(report.temporalSamplingCoverage.definition).toMatch(/startSec <= t < endSec/);
  });

  it('counts a sample moved to exactly the end of the event as outside', () => {
    const r = buildReport({
      ...input,
      samples: {
        ...input.samples,
        uniform: resolveSamples(
          input.samples.uniform!.map((s) => s.time),
          [{ baseIndex: 4, time: 7.7 }],
        ),
      },
    });
    const cov = r.temporalSamplingCoverage.perStrategy as Record<string, any>;
    expect(r.sampling.strategies.uniform!.requestedTimestampsSec[4]).toBe(7.7);
    expect(cov.uniform.events[0]).toMatchObject({
      timestampsInside: 0,
      hasTimestampInside: false,
      nearestSampleIndex: 4,
      nearestSampleDistanceSec: 0,
    });
  });

  it('lists an event with no duration but states no coverage for it', () => {
    const r = buildReport({
      ...input,
      events: [{ id: 'e', label: 'Empty', start: 7.3, end: 7.3 }],
    });
    expect(r.events).toEqual([
      { index: 0, label: 'Empty', startSec: 7.3, endSec: 7.3, active: false, overlapsWith: [] },
    ]);
    const cov = r.temporalSamplingCoverage.perStrategy as Record<string, any>;
    expect(cov.uniform.events).toEqual([]);
    expect(cov.random.events).toEqual([]);
  });

  it('reports every event in time order, with overlaps and coverage for each', () => {
    const r = buildReport({
      ...input,
      events: [
        { id: 'event-1', label: 'Red flash', start: 7.3, end: 7.7 },
        { id: 'event-2', label: 'Wide', start: 2, end: 8 },
        { id: 'event-3', label: 'Early', start: 0, end: 1 },
      ],
      activeEvent: 'event-2',
    });
    expect(r.events.map((e) => [e.label, e.active, e.overlapsWith])).toEqual([
      ['Early', false, []],
      ['Wide', true, [2]],
      ['Red flash', false, [1]],
    ]);
    const cov = r.temporalSamplingCoverage.perStrategy as Record<string, any>;
    expect(cov.uniform.events.map((e: any) => [e.eventIndex, e.label, e.timestampsInside])).toEqual(
      [
        [0, 'Early', 1],
        [1, 'Wide', 4],
        [2, 'Red flash', 0],
      ],
    );
  });

  it('omits events when none is annotated', () => {
    const r = buildReport({ ...input, events: [] });
    expect(r.events).toEqual([]);
    expect((r.temporalSamplingCoverage.perStrategy as Record<string, any>).uniform.events).toEqual(
      [],
    );
  });

  it('survives a JSON round trip and documents precision', () => {
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
    expect(report.notes.timestampDecimals).toBe(6);
    expect(report.notes.limitations.length).toBeGreaterThan(3);
  });
});

describe('fixed-rate and custom lanes in the report', () => {
  const rate = { fps: 2, overCap: 'spread' as const };
  const custom = { raw: '7.5\n1\nfoo\n1\n13', unit: 's' as const, source: 'pipeline.csv' };
  const r = buildReport({
    ...input,
    rate,
    custom,
    samples: {
      uniform: input.samples.uniform,
      rate: resolveSamples(rateStrategy.sample({ duration, budget }, rate)),
      custom: resolveSamples(customStrategy.sample({ duration, budget }, custom)),
    },
  });

  it('reports only the lanes on the timeline, in lane order', () => {
    expect(r.sampling.lanes).toEqual(['uniform', 'rate', 'custom']);
    expect(Object.keys(r.sampling.strategies)).toEqual(['uniform', 'rate', 'custom']);
  });

  it('spells out the rate grid and the cap', () => {
    expect(r.sampling.strategies.rate!.config).toMatchObject({
      fps: 2,
      gridCount: 24,
      frameCap: 8,
      capped: true,
      overCap: 'spread',
    });
    expect(r.sampling.strategies.rate!.requestedTimestampsSec).toHaveLength(8);
  });

  it('keeps the custom input verbatim and lists every excluded entry', () => {
    const c = r.sampling.strategies.custom!.config as Record<string, any>;
    expect(c.input).toBe(custom.raw);
    expect(c.source).toBe('pipeline.csv');
    expect(c.budgetApplies).toBe(false);
    expect(c.normalization).toMatchObject({ entriesRead: 5, timestampsUsed: 2, sorted: true });
    expect(c.normalization.excluded).toEqual([
      { line: 3, text: 'foo', reason: 'invalid' },
      { line: 4, text: '1', reason: 'duplicate', duplicateOf: { line: 2 } },
      { line: 5, text: '13', reason: 'beyond-end' },
    ]);
    expect(r.sampling.strategies.custom!.requestedTimestampsSec).toEqual([1, 7.5]);
  });

  it('marks a sample at the exact clip end, keeping its requested timestamp', () => {
    const atEnd = { raw: `1\n${duration}`, unit: 's' as const, source: null };
    const e = buildReport({
      ...input,
      custom: atEnd,
      samples: { custom: resolveSamples(customStrategy.sample({ duration, budget }, atEnd)) },
    });
    const samples = e.sampling.strategies.custom!.samples as Record<string, unknown>[];
    expect(samples[0]).not.toHaveProperty('atClipEnd');
    expect(samples[1]).toMatchObject({ requestedSec: duration, atClipEnd: true });
  });

  it('covers the event per lane, with no budget sweep for a custom list', () => {
    const cov = r.temporalSamplingCoverage.perStrategy as Record<string, any>;
    expect(cov.custom.events[0]).toMatchObject({ hasTimestampInside: true, acrossBudgets: null });
    expect(cov.rate.events[0].acrossBudgets.budgets).toHaveLength(31);
  });
});

describe('reportFileName', () => {
  it('derives a safe file name', () => {
    expect(reportFileName('clip one.webm')).toBe('clip_one.frameblind-report.json');
    expect(reportFileName('')).toBe('video.frameblind-report.json');
  });
});
