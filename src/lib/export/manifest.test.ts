import { describe, expect, it } from 'vitest';
import { buildManifest, contactLayout, frameFileName, singleFrameName } from './manifest';
import type { ProjectMedia } from '../project/format';

const media = { fileName: 'c.mp4', fingerprint: 'f'.repeat(64) } as ProjectMedia;
const sample = (index: number, time: number, manual = false) => ({
  index,
  time,
  baseIndex: index,
  manual,
  algorithmTime: manual ? time + 1 : time,
});

describe('frame manifest', () => {
  it('keeps sample order and reports presented times only where verified', () => {
    const frames = [
      {
        sample: sample(1, 5, true),
        file: 'b',
        reportedSec: 5,
        mediaTimeSec: 4.98,
        width: 10,
        height: 5,
      },
      { sample: sample(0, 1), file: 'a', reportedSec: 1, mediaTimeSec: 0.98, width: 10, height: 5 },
    ];
    const m = buildManifest({
      strategy: 'uniform',
      strategyLabel: 'Uniform',
      config: 'x',
      media,
      presentedTime: 'frame',
      frames,
    });
    expect(m.frames.map((f) => [f.order, f.sampleNumber, f.file])).toEqual([
      [0, 1, 'a'],
      [1, 2, 'b'],
    ]);
    expect(m.frames[1]).toMatchObject({
      requestedSec: 5,
      algorithmSec: 6,
      manual: true,
      presentedFrameSec: 4.98,
    });
    const u = buildManifest({
      strategy: 'uniform',
      strategyLabel: 'Uniform',
      config: 'x',
      media,
      presentedTime: 'unchecked',
      frames,
    });
    expect(u.frames[0]!.presentedFrameSec).toBeNull();
    expect(u.frames[0]!.mediaTimeSec).toBe(0.98);
  });
  it('names files so they sort in sample order and tell samples from context', () => {
    expect(frameFileName('uniform', 3, 7.25, 8)).toBe('frames/03_uniform_t0007.250.png');
    expect(frameFileName('custom', 3, 7.25, 120)).toBe('frames/003_custom_t0007.250.png');
    expect(singleFrameName('clip.mp4', 'sample', 1.5, 'random', 2)).toBe(
      'clip_sample-random-2_t1.500.png',
    );
    expect(singleFrameName('clip.mp4', 'context', 1.5)).toBe('clip_context_t1.500.png');
  });
});

describe('contactLayout', () => {
  it('places every frame in a grid near 16:9', () => {
    const l = contactLayout(8, 1920, 1080);
    expect(l.cols * l.rows).toBeGreaterThanOrEqual(8);
    expect(l.cells).toHaveLength(8);
    expect(l.width / l.height).toBeGreaterThan(1.2);
    expect(l.cells[1]!.x).toBeGreaterThan(l.cells[0]!.x);
    const portrait = contactLayout(8, 1080, 1920);
    expect(portrait.cols).toBeGreaterThan(l.cols);
  });
});
