/** One frame the browser reported presenting, from `requestVideoFrameCallback`. */
export interface PresentedFrame {
  mediaTime: number;
  /** The browser's running count of frames it has presented, when it reports one. */
  presentedFrames?: number;
}

/**
 * Per-frame spacings that differ by no more than this, or by this fraction of the spacing, are
 * taken as the same period. Container timestamps are often rounded (WebM stores milliseconds),
 * so one 30 fps frame can step by 33 ms or by 34 ms.
 */
const AGREE_S = 0.0015;
const AGREE_FRACTION = 0.05;
/** How far a step may be from a whole number of periods and still be counted as that many. */
const FIT_FRACTION = 0.25;

/**
 * The typical time between consecutive frames, in seconds, or null when the frames seen do not
 * determine it.
 *
 * Each step between two reports spans a whole number of the clip's frames, by its own
 * timestamps, so how late a report arrives does not matter. How many frames a step spans is not
 * reported. The browser's counter of presented frames is a lower bound: a busy browser reports
 * some frames late or not at all, and frames it dropped are not counted (seen in Chromium on
 * Linux, where a third of a second can go by with two frames fewer counted than played). Each
 * step divided by its count is therefore never shorter than the frame period, and can be much
 * longer. Averaging those reads the clip as slower than it is.
 *
 * So the period is taken from the shortest per-frame spacings, and only when at least two steps
 * agree on it. Every step that is close to a whole number of those periods (never fewer than
 * counted) then contributes its whole span: the period is the total span over the total number
 * of frames, which also averages out rounded timestamps. Unless most of the media time played is
 * whole frames of that period, the frames seen do not show a single period, and there is no
 * estimate.
 */
export function framePeriodFrom(frames: readonly PresentedFrame[]): number | null {
  const steps: { span: number; counted: number }[] = [];
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1]!;
    const b = frames[i]!;
    const span = b.mediaTime - a.mediaTime;
    if (!(span > 1e-6)) continue;
    const counted =
      a.presentedFrames !== undefined && b.presentedFrames !== undefined
        ? b.presentedFrames - a.presentedFrames
        : 1;
    steps.push({ span, counted: Math.max(1, counted) });
  }
  if (steps.length < 3) return null;

  const spacing = steps.map((s) => s.span / s.counted).sort((x, y) => x - y);
  const shortest = spacing[0]!;
  const agreeing = spacing.filter(
    (d) => d - shortest <= Math.max(AGREE_S, shortest * AGREE_FRACTION),
  );
  if (agreeing.length < 2) return null;
  const mid = agreeing.length / 2;
  let period =
    agreeing.length % 2 ? agreeing[Math.floor(mid)]! : (agreeing[mid - 1]! + agreeing[mid]!) / 2;

  const frameCount = (s: { span: number; counted: number }) => {
    const n = Math.max(s.counted, Math.round(s.span / period));
    return Math.abs(s.span - n * period) <= period * FIT_FRACTION ? n : null;
  };
  // Short steps first: a period still off by rounding cannot be mistaken there for a step of one
  // frame more or less. Then every step, with the refined period.
  for (const most of [4, Infinity]) {
    let span = 0;
    let count = 0;
    for (const s of steps) {
      const n = frameCount(s);
      if (n === null || n > most) continue;
      span += s.span;
      count += n;
    }
    if (count > 0) period = span / count;
  }
  // Most of the media time played must be whole frames of this period.
  const total = steps.reduce((sum, s) => sum + s.span, 0);
  const fitting = steps.reduce((sum, s) => sum + (frameCount(s) === null ? 0 : s.span), 0);
  return fitting * 2 > total ? period : null;
}

/** The outcome of one measurement: `fps` is null when too few frames were presented. */
interface Measured {
  fps: number | null;
  presentedTime?: PresentedTimeCheck;
  /** Playback was seen to skip frames, so the spacing it showed is not the clip's frame period. */
  skippedFrames?: boolean;
}

/** How long the decoder must have had nothing to do before the frame rate is measured again. */
export const QUIET_BEFORE_RETRY_MS = 400;

/**
 * Measures the frame rate, and measures again when the first attempt saw too few frames or left
 * the presented-time check incomplete.
 *
 * The first attempt runs while the document's frames are being extracted. A browser busy with
 * that may report only a couple of presented frames in the time allowed (seen in WebKit on
 * Linux), which is not a measurement. Later attempts therefore wait until the decoder has gone
 * quiet, instead of competing with the extraction again. A busy Firefox can also play too few
 * frames to probe between, or answer a probe's seek with no callback at all.
 */
export async function measureFrameRate<T extends Measured>(
  source: { estimateFrameRate(): Promise<T>; whenQuiet(ms: number): Promise<void> },
  attempts = 3,
): Promise<T> {
  const settled = (r: T) => r.fps !== null && r.presentedTime !== 'unchecked';
  let result = await source.estimateFrameRate();
  for (let i = 1; i < attempts && !settled(result); i++) {
    await source.whenQuiet(QUIET_BEFORE_RETRY_MS);
    const next = await source.estimateFrameRate();
    // A later attempt that saw too few frames does not replace a frame rate already measured,
    // but one that caught playback skipping frames does: the earlier rate may have been as wrong.
    if (next.fps !== null || result.fps === null || next.skippedFrames) result = next;
  }
  return result;
}

/**
 * Whether this browser's presented-frame times can be read as measurements.
 *
 * `requestVideoFrameCallback` reports a `mediaTime` for each presented frame, but browsers fill
 * it differently: some give the presented frame's own timestamp, some give back the time that was
 * asked for. The check seeks between two frames seen during playback and compares the answer
 * with both.
 *
 * - `frame`: every probe reported the timestamp of the frame before it. Presented times are shown.
 * - `requested`: every probe reported the requested time. Presented times are not observable.
 * - `inconsistent`: a probe matched neither, or two disagreed. Presented times are not trusted.
 * - `unchecked`: there were no two played frames to probe between, or a probe got no callback.
 * - `pending`: the check has not finished.
 */
export type PresentedTimeCheck = 'frame' | 'requested' | 'inconsistent' | 'unchecked' | 'pending';

/** One probe: a seek to `requested`, strictly between frames starting at `frameStart` and `nextFrameStart`. */
export interface PresentedProbe {
  requested: number;
  frameStart: number;
  nextFrameStart: number;
  /** `mediaTime` the browser reported for the frame it presented, or null if it reported none. */
  presented: number | null;
}

/**
 * Where to probe: just past midway between consecutive frames seen during playback, so a frame
 * timestamp and the requested time are about half a frame apart and cannot be confused. Off
 * midway so that, if playback skipped every other frame, the request does not land exactly on
 * the skipped frame's start, and that frame can be told from the request echoed.
 */
const PROBE_AT = 0.55;

export function probeTimes(
  frames: readonly PresentedFrame[],
  period: number | null,
  count = 2,
): Omit<PresentedProbe, 'presented'>[] {
  if (period === null) return [];
  const pairs: Omit<PresentedProbe, 'presented'>[] = [];
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1]!;
    const b = frames[i]!;
    const step = b.mediaTime - a.mediaTime;
    const adjacent =
      a.presentedFrames === undefined ||
      b.presentedFrames === undefined ||
      b.presentedFrames - a.presentedFrames === 1;
    if (adjacent && Math.abs(step - period) <= period * 0.25) {
      pairs.push({
        requested: a.mediaTime + PROBE_AT * step,
        frameStart: a.mediaTime,
        nextFrameStart: b.mediaTime,
      });
    }
  }
  if (pairs.length <= count) return pairs;
  // Spread the probes over the frames that were seen rather than taking the first ones.
  return Array.from(
    { length: count },
    (_, k) => pairs[Math.floor(((k + 0.5) * pairs.length) / count)]!,
  );
}

/**
 * How closely a reported time must match a candidate. Browsers report these times to a
 * millisecond or better; frame starts nearby are a frame period (tens of ms) apart.
 */
const MATCH_S = 0.002;

type ProbeKind = 'frame' | 'requested' | 'skipped' | 'other' | 'none';

function probeKind(p: PresentedProbe): ProbeKind {
  if (p.presented === null) return 'none';
  const tolerance = Math.min(MATCH_S, (p.nextFrameStart - p.frameStart) / 4);
  if (Math.abs(p.presented - p.frameStart) <= tolerance) return 'frame';
  if (Math.abs(p.presented - p.requested) <= tolerance) return 'requested';
  if (p.presented > p.frameStart && p.presented < p.nextFrameStart) return 'skipped';
  return 'other';
}

/**
 * Whether a probe found a frame between two frames that playback presented one after the other.
 * Then playback skipped frames (seen in a busy Chromium, which presents every second or third
 * frame and counts only those), and the frame period measured from it is wrong.
 */
export function probesFoundSkippedFrames(probes: readonly PresentedProbe[]): boolean {
  return probes.some((p) => probeKind(p) === 'skipped');
}

export function classifyPresentedTimes(probes: readonly PresentedProbe[]): PresentedTimeCheck {
  if (probes.length === 0) return 'unchecked';
  const kinds = probes.map(probeKind);
  // A probe with no answer, or one made between frames that were not neighbours, contradicts
  // nothing but leaves the check incomplete.
  if (kinds.includes('skipped')) return 'unchecked';
  if (kinds.includes('other') || (kinds.includes('frame') && kinds.includes('requested')))
    return 'inconsistent';
  if (kinds.includes('none')) return 'unchecked';
  return kinds[0] as 'frame' | 'requested';
}
