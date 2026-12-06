import { describe, expect, it } from 'vitest';
import {
  classifyPresentedTimes,
  framePeriodFrom,
  measureFrameRate,
  probeTimes,
  probesFoundSkippedFrames,
} from './frameRate';

const every = (period: number, count: number, round = (t: number) => t) =>
  Array.from({ length: count }, (_, i) => ({
    mediaTime: round(i * period),
    presentedFrames: i + 1,
  }));

describe('framePeriodFrom', () => {
  it('measures the spacing of consecutive frames', () => {
    expect(framePeriodFrom(every(1 / 24, 24))).toBeCloseTo(1 / 24, 9);
  });

  it('averages out timestamps rounded to milliseconds', () => {
    const ms = (t: number) => Math.round(t * 1000) / 1000;
    expect(1 / framePeriodFrom(every(1 / 30, 24, ms))!).toBeCloseTo(30, 0);
  });

  it('does not read frames that went unreported as one long frame', () => {
    // A busy browser reports every tenth frame of a 30 fps clip; its counter says so.
    const sparse = every(1 / 30, 240).filter((_, i) => i % 10 === 0);
    expect(1 / framePeriodFrom(sparse)!).toBeCloseTo(30, 6);
    // Uneven reporting: gaps of 1, 3, 1, 5, 2 frames.
    const all = every(1 / 30, 40);
    const uneven = [0, 1, 4, 5, 10, 12, 13, 14].map((i) => all[i]!);
    expect(1 / framePeriodFrom(uneven)!).toBeCloseTo(30, 6);
  });

  it('measures without a frame counter, reading a missed frame as two', () => {
    const frames = every(1 / 25, 24).map(({ mediaTime }) => ({ mediaTime }));
    frames.splice(5, 1); // one frame missed
    expect(1 / framePeriodFrom(frames)!).toBeCloseTo(25, 6);
  });

  it('gives no estimate from fewer than four frames, or frames that do not advance', () => {
    expect(framePeriodFrom(every(1 / 30, 3))).toBeNull();
    expect(framePeriodFrom(Array.from({ length: 10 }, () => ({ mediaTime: 1 })))).toBeNull();
  });
});

/**
 * Frames from steps of [milliseconds of media time, frames the browser's counter went up by],
 * as recorded from requestVideoFrameCallback.
 */
const recorded = (steps: [number, number][], start = 2.5) => {
  const frames = [{ mediaTime: start, presentedFrames: 40 }];
  for (const [ms, counted] of steps) {
    const last = frames.at(-1)!;
    frames.push({
      mediaTime: last.mediaTime + ms / 1000,
      presentedFrames: last.presentedFrames + counted,
    });
  }
  return frames;
};

/** A small deterministic generator, so the simulated playback is the same on every run. */
const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 2 ** 32;
  return seed / 2 ** 32;
};

describe('framePeriodFrom with frames the browser dropped', () => {
  // Recorded in CI (Chromium, Linux) while the 30 fps sample clip opened and its frames were
  // extracted. After a stall the counter went up by fewer frames than the timestamps advanced:
  // 333 ms is ten frames, counted as seven. The previous estimate read these as 19.1, 21.8,
  // 29.4 and 29.4 fps.
  it.each([
    [
      [
        [333, 7],
        [34, 1],
        [400, 7],
        [66, 2],
      ],
    ],
    [
      [
        [67, 1],
        [367, 8],
        [33, 1],
        [33, 1],
      ],
    ],
    [
      [
        [666, 19],
        [34, 1],
        [33, 1],
      ],
    ],
    [
      [
        [434, 12],
        [33, 1],
        [33, 1],
        [34, 1],
      ],
    ],
  ] as [number, number][][][])(
    'reads frames that went uncounted as frames, not as a longer period (%#)',
    (steps) => {
      expect(Math.abs(1 / framePeriodFrom(recorded(steps))! - 30)).toBeLessThan(0.1);
    },
  );

  it('gives no estimate when no two steps agree on a period', () => {
    // Recorded in CI. 100 ms over 2, 367 ms over 9 and 133 ms over 3 fit 33.3 ms with frames
    // dropped, and fit about 41 ms almost as well: nothing in them tells the two apart.
    expect(
      framePeriodFrom(
        recorded([
          [100, 2],
          [367, 9],
          [133, 3],
        ]),
      ),
    ).toBeNull();
    // One step of a single frame, and two long ones that each lost frames from the count.
    expect(
      framePeriodFrom(
        recorded([
          [300, 7],
          [33, 1],
          [400, 8],
        ]),
      ),
    ).toBeNull();
  });

  it('is not pulled down by frames dropped anywhere in a playback', () => {
    // 30 fps with timestamps in whole milliseconds, as in CI: between reports of single frames,
    // stalls of 6 to 15 frames in which one to three frames go uncounted.
    const random = seeded(7);
    const ms = (i: number) => Math.round((i * 1000) / 30) / 1000;
    const frames = [{ mediaTime: ms(0), presentedFrames: 0 }];
    let index = 0;
    for (let n = 0; n < 23; n++) {
      const gap = n % 3 === 0 ? 1 : 6 + Math.floor(random() * 10);
      const dropped = gap === 1 ? 0 : 1 + Math.floor(random() * 3);
      index += gap;
      frames.push({
        mediaTime: ms(index),
        presentedFrames: frames.at(-1)!.presentedFrames + gap - dropped,
      });
    }
    expect(Math.abs(1 / framePeriodFrom(frames)! - 30)).toBeLessThan(0.05);
  });

  it.each([
    [24000 / 1001, 'NTSC film'],
    [25, 'PAL'],
    [60000 / 1001, 'NTSC'],
    [120, 'high frame rate'],
  ])('measures %f fps (%s) from timestamps rounded to milliseconds', (fps) => {
    const ms = (t: number) => Math.round(t * 1000) / 1000;
    const frames = every(1 / fps, 24, ms);
    // Every third frame dropped from the count, after its predecessor was reported.
    const thinned = frames.filter((_, i) => i % 3 !== 1);
    const period = framePeriodFrom(thinned)!;
    // The span of 23 frames is known to a millisecond: the estimate can be no closer than that.
    const bound = 0.001 / (23 / fps);
    expect(Math.abs(1 / period / fps - 1)).toBeLessThan(bound);
  });

  it('gives the average spacing of a clip whose frames vary a little', () => {
    // Frame durations of 30 to 36.6 ms, as in a phone recording at a nominal 30 fps.
    const random = seeded(3);
    const frames = [{ mediaTime: 0, presentedFrames: 0 }];
    for (let i = 1; i < 24; i++) {
      frames.push({
        mediaTime: frames.at(-1)!.mediaTime + 0.03 + random() * 0.0066,
        presentedFrames: i,
      });
    }
    const average = frames.at(-1)!.mediaTime / 23;
    expect(framePeriodFrom(frames)! / average).toBeCloseTo(1, 2);
  });

  it('gives no estimate for frames with no single period', () => {
    // Alternating frames of 33 ms and 50 ms: neither is the clip's period.
    const frames = [{ mediaTime: 0, presentedFrames: 0 }];
    for (let i = 1; i < 24; i++) {
      frames.push({
        mediaTime: frames.at(-1)!.mediaTime + (i % 2 ? 0.033 : 0.05),
        presentedFrames: i,
      });
    }
    expect(framePeriodFrom(frames)).toBeNull();
  });
});

describe('measureFrameRate', () => {
  const source = (results: (number | null)[]) => {
    const log: string[] = [];
    return {
      log,
      estimateFrameRate: async () => {
        log.push('measure');
        return { fps: results.shift() ?? null };
      },
      whenQuiet: async () => {
        log.push('quiet');
      },
    };
  };

  it('measures once when the first attempt gives a rate', async () => {
    const s = source([30]);
    expect(await measureFrameRate(s)).toEqual({ fps: 30 });
    expect(s.log).toEqual(['measure']);
  });

  it('waits for the decoder to go quiet before measuring again', async () => {
    const s = source([null, 30]);
    expect(await measureFrameRate(s)).toEqual({ fps: 30 });
    expect(s.log).toEqual(['measure', 'quiet', 'measure']);
  });

  it('measures again while the presented-time check is incomplete', async () => {
    const results = [
      { fps: 30, presentedTime: 'unchecked' as const },
      { fps: 30, presentedTime: 'requested' as const },
    ];
    const log: string[] = [];
    const s = {
      estimateFrameRate: async () => (log.push('measure'), results.shift()!),
      whenQuiet: async () => void log.push('quiet'),
    };
    expect(await measureFrameRate(s)).toEqual({ fps: 30, presentedTime: 'requested' });
    expect(log).toEqual(['measure', 'quiet', 'measure']);
  });

  it('keeps a measured rate when a later attempt sees too few frames', async () => {
    const results = [
      { fps: 30, presentedTime: 'unchecked' as const },
      { fps: null, presentedTime: 'unchecked' as const },
      { fps: null, presentedTime: 'unchecked' as const },
    ];
    const s = { estimateFrameRate: async () => results.shift()!, whenQuiet: async () => {} };
    expect(await measureFrameRate(s)).toEqual({ fps: 30, presentedTime: 'unchecked' });
  });

  it('drops a measured rate when a later attempt catches playback skipping frames', async () => {
    const results = [
      { fps: 10, presentedTime: 'unchecked' as const },
      { fps: null, presentedTime: 'unchecked' as const, skippedFrames: true },
      { fps: null, presentedTime: 'unchecked' as const },
    ];
    const s = { estimateFrameRate: async () => results.shift()!, whenQuiet: async () => {} };
    expect((await measureFrameRate(s)).fps).toBeNull();
  });

  it('gives up after the allowed attempts and reports no rate', async () => {
    const s = source([null, null, null, 30]);
    expect(await measureFrameRate(s)).toEqual({ fps: null });
    expect(s.log.filter((x) => x === 'measure')).toHaveLength(3);
  });
});

describe('presented-time check', () => {
  const period = 1 / 30;
  const played = every(period, 24, (t) => Math.round(t * 1000) / 1000);

  it('probes just past midway between adjacent played frames, spread over the playback', () => {
    const probes = probeTimes(played, period);
    expect(probes).toHaveLength(2);
    for (const p of probes) {
      expect(p.requested).toBeCloseTo(p.frameStart + 0.55 * (p.nextFrameStart - p.frameStart), 9);
      expect(p.nextFrameStart).toBeGreaterThan(p.frameStart);
    }
    expect(probes[0]!.frameStart).not.toBe(probes[1]!.frameStart);
  });

  it('does not probe without a frame period, or across frames that were skipped', () => {
    expect(probeTimes(played, null)).toEqual([]);
    const skipped = [0, 1, 3, 4].map((n) => ({ mediaTime: n * period, presentedFrames: n }));
    const probes = probeTimes(skipped, period, 10);
    expect(probes.map((p) => Math.round(p.frameStart / period))).toEqual([0, 3]);
  });

  const at = (presented: (p: { requested: number; frameStart: number }) => number | null) =>
    probeTimes(played, period).map((p) => ({ ...p, presented: presented(p) }));

  it('accepts a browser that reports the frame before the request', () => {
    expect(classifyPresentedTimes(at((p) => p.frameStart))).toBe('frame');
  });

  it('rejects a browser that echoes the request', () => {
    expect(classifyPresentedTimes(at((p) => p.requested))).toBe('requested');
  });

  it('rejects frames that are late, mixed, or missing', () => {
    expect(classifyPresentedTimes(at((p) => p.frameStart + 2 * period))).toBe('inconsistent');
    let n = 0;
    expect(classifyPresentedTimes(at((p) => (n++ ? p.requested : p.frameStart)))).toBe(
      'inconsistent',
    );
    expect(classifyPresentedTimes(at(() => null))).toBe('unchecked');
    // A probe with no callback (seen in a busy Firefox) leaves the check incomplete, not failed.
    let m = 0;
    expect(classifyPresentedTimes(at((p) => (m++ ? p.requested : null)))).toBe('unchecked');
    let k = 0;
    expect(classifyPresentedTimes(at((p) => (k++ ? p.frameStart : null)))).toBe('unchecked');
    // A time near, but not at, the request is a frame of its own that playback did not show.
    expect(classifyPresentedTimes(at((p) => p.requested + 0.006))).toBe('unchecked');
    // A frame left over from playback, reported for the first seek after it (seen in Chromium).
    let j = 0;
    expect(
      classifyPresentedTimes(at((p) => (j++ ? p.frameStart : p.frameStart + 7 * period))),
    ).toBe('inconsistent');
    expect(classifyPresentedTimes([])).toBe('unchecked');
  });

  it('recognises a frame that playback skipped, and leaves the check incomplete', () => {
    // A busy Chromium presented every third frame of a 30 fps clip and counted only those, so
    // playback looked like 10 fps; a probe midway between two of them found the frame between.
    // With every second frame presented, a probe at the exact midpoint would land on the skipped
    // frame's start and look like the request echoed.
    const real = 1 / 30;
    const ms = (t: number) => Math.round(t * 1000) / 1000;
    for (const skip of [2, 3, 4]) {
      const played = every(skip * real, 12, ms);
      const probes = probeTimes(played, framePeriodFrom(played)).map((p) => ({
        ...p,
        // A browser that reports the frame it shows: the last real frame starting at or before.
        presented: ms(Math.floor((p.requested + 1e-9) / real) * real),
      }));
      expect(probes.length).toBeGreaterThan(0);
      expect(probesFoundSkippedFrames(probes)).toBe(true);
      expect(classifyPresentedTimes(probes)).toBe('unchecked');
    }
    expect(probesFoundSkippedFrames(at((p) => p.frameStart))).toBe(false);
    expect(probesFoundSkippedFrames(at((p) => p.requested))).toBe(false);
  });
});
