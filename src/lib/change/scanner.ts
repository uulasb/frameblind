import { openVideoElement, unloadVideo } from '../video/extractor';
import { CHANGE_HEIGHT, CHANGE_WIDTH, lumaOf, meanAbsDiff, type ChangeRow } from './track';

/** Playback speeds the scan offers. 4× is the default; 1× sees every frame the browser shows. */
export const SCAN_RATES = [4, 1] as const;
export type ScanRate = (typeof SCAN_RATES)[number];

export const SCAN_METHOD =
  'requestVideoFrameCallback during muted playback on a private video element; each presented frame is reduced to 96×54 luma and compared with the previous one';

/** Playing with no new frame for this long ends the scan. */
export const STALL_MS = 8000;
/** No scan plays longer than this, whatever the clip's length. */
export const MAX_SCAN_MS = 20 * 60_000;
const TICK_MS = 250;

/** How long a scan may play: half again its expected time plus a margin, capped. */
export function scanLimitMs(duration: number, rate: ScanRate): number {
  return Math.min(MAX_SCAN_MS, ((duration * 1000) / rate) * 1.5 + 15_000);
}

/** Why a scan is not playing right now. */
export type ScanHold = 'extraction' | 'background' | null;

export type ScanEnd = 'done' | 'cancelled' | 'time-limit' | 'stalled' | 'failed';

export interface ScanProgress {
  rows: readonly ChangeRow[];
  /** The latest media time measured. */
  reachedSec: number;
  hold: ScanHold;
  /** Time spent playing, which is what the limit counts. Holds do not count. */
  activeMs: number;
}

export interface ScanResult extends ScanProgress {
  end: ScanEnd;
  /** The media time of the last frame when playback reached the end of the clip. */
  endedAt: number | null;
  error: string | null;
}

/** The scan of one document, as the workspace keeps it. */
export interface ChangeScan {
  /** 'off' until the user adds the lane; nothing is scanned before that. */
  status: 'off' | 'scanning' | ScanEnd;
  hold: ScanHold;
  rate: ScanRate;
  rows: readonly ChangeRow[];
  reachedSec: number;
  /** The media time of the last frame, when the scan played to the end of the clip. */
  endedAt: number | null;
  activeMs: number;
  limitMs: number;
  /** Wall-clock time from start to end, holds included. */
  wallMs: number;
  error: string | null;
}

export interface ScanOptions {
  rate: ScanRate;
  signal: AbortSignal;
  /** Polled while scanning. The scan pauses for as long as it returns a reason. */
  hold: () => ScanHold;
  onProgress: (progress: ScanProgress) => void;
}

/**
 * Plays the clip on its own decoder and scores every presented frame against the one before.
 * The scan never seeks: it pauses and resumes, so the comparisons stay continuous across holds.
 */
export async function scanPictureChange(url: string, opts: ScanOptions): Promise<ScanResult> {
  const rows: ChangeRow[] = [];
  let reachedSec = 0;
  let activeMs = 0;
  const result = (end: ScanEnd, endedAt: number | null = null, error: string | null = null) => ({
    rows,
    reachedSec,
    hold: null,
    activeMs,
    end,
    endedAt,
    error,
  });
  if (opts.signal.aborted) return result('cancelled');

  // The document already plays this file, so a load error here is usually a decoder that was
  // still being released (Linux WebKit, right after a previous scan). One retry covers it.
  let video: HTMLVideoElement | null = null;
  for (let attempt = 0; !video; attempt++) {
    try {
      video = await openVideoElement(url);
    } catch (e) {
      if (attempt > 0 || opts.signal.aborted)
        return result(
          opts.signal.aborted ? 'cancelled' : 'failed',
          null,
          opts.signal.aborted ? null : e instanceof Error ? e.message : String(e),
        );
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (opts.signal.aborted) {
    unloadVideo(video);
    return result('cancelled');
  }
  if (!video.requestVideoFrameCallback) {
    unloadVideo(video);
    return result('failed', null, 'This browser does not report presented video frames.');
  }

  const limitMs = scanLimitMs(video.duration, opts.rate);
  const canvas = document.createElement('canvas');
  canvas.width = CHANGE_WIDTH;
  canvas.height = CHANGE_HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  // A browser that has not painted the paused element yet (Linux WebKit) leaves the canvas
  // transparent, which is not a black frame. It gets a few animation frames to paint; if it still
  // has not, the comparisons start at the first frame playback reports.
  let first = new Uint8ClampedArray(4);
  for (let i = 0; i < 10 && first[3] === 0 && !opts.signal.aborted; i++) {
    if (i > 0) await new Promise((r) => requestAnimationFrame(r));
    ctx.drawImage(video, 0, 0, CHANGE_WIDTH, CHANGE_HEIGHT);
    first = ctx.getImageData(0, 0, CHANGE_WIDTH, CHANGE_HEIGHT).data;
  }
  if (opts.signal.aborted) {
    unloadVideo(video);
    return result('cancelled');
  }

  return new Promise<ScanResult>((resolve) => {
    let finished = false;
    let prev: Float32Array | null = null;
    let prevT = 0;
    let lastFrameAt = performance.now();
    let lastTick = performance.now();
    let hold: ScanHold = null;
    let callback = 0;

    const finish = (end: ScanEnd, error: string | null = null) => {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      video.cancelVideoFrameCallback?.(callback);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('error', onError);
      opts.signal.removeEventListener('abort', onAbort);
      video.pause();
      unloadVideo(video);
      resolve(result(end, end === 'done' ? reachedSec : null, error));
    };

    const onFrame: VideoFrameRequestCallback = (now, meta) => {
      if (finished) return;
      const t = Number.isFinite(meta.mediaTime) ? meta.mediaTime : video.currentTime;
      // Transparent pixels would otherwise keep the previous frame showing through.
      ctx.clearRect(0, 0, CHANGE_WIDTH, CHANGE_HEIGHT);
      ctx.drawImage(video, 0, 0, CHANGE_WIDTH, CHANGE_HEIGHT);
      const luma = lumaOf(ctx.getImageData(0, 0, CHANGE_WIDTH, CHANGE_HEIGHT).data);
      if (prev && t > prevT) rows.push({ from: prevT, to: t, score: meanAbsDiff(prev, luma) });
      if (!prev || t > prevT) {
        prev = luma;
        prevT = t;
        reachedSec = t;
      }
      lastFrameAt = now;
      callback = video.requestVideoFrameCallback(onFrame);
    };
    const onEnded = () => finish('done');
    const onError = () => finish('failed', 'The video stopped decoding during the scan.');
    const onAbort = () => finish('cancelled');

    const play = () => {
      lastFrameAt = performance.now();
      video.play().catch((e: unknown) => {
        if (finished || (e instanceof DOMException && e.name === 'AbortError')) return;
        finish('failed', e instanceof Error ? e.message : String(e));
      });
    };

    const tick = () => {
      const now = performance.now();
      if (!video.paused) activeMs += now - lastTick;
      lastTick = now;
      hold = document.hidden ? 'background' : opts.hold();
      if (hold && !video.paused) video.pause();
      else if (!hold && video.paused && !video.ended) play();
      if (!hold && !video.paused && now - lastFrameAt > STALL_MS) return finish('stalled');
      if (activeMs > limitMs) return finish('time-limit');
      opts.onProgress({ rows, reachedSec, hold, activeMs });
    };

    // The frame on show before playback is the first one compared: playback reports only the
    // frames after it, so without this the start of the clip would stay unscanned.
    if (first[3] !== 0) {
      prev = lumaOf(first);
      prevT = video.currentTime;
    }
    video.playbackRate = opts.rate;
    video.addEventListener('ended', onEnded);
    video.addEventListener('error', onError);
    opts.signal.addEventListener('abort', onAbort);
    callback = video.requestVideoFrameCallback(onFrame);
    const timer = setInterval(tick, TICK_MS);
    tick();
  });
}
