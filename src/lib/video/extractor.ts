import { clamp } from '../time';
import {
  classifyPresentedTimes,
  framePeriodFrom,
  probesFoundSkippedFrames,
  probeTimes,
  type PresentedFrame,
  type PresentedProbe,
  type PresentedTimeCheck,
} from './frameRate';

/**
 * Browser-based frame extraction.
 *
 * Seeking an HTMLVideoElement is not guaranteed to be frame-accurate: the
 * browser picks which decoded frame to show for a requested time. We therefore
 * record three separate values per capture and never conflate them:
 *
 * - `requested`: the timestamp the sampling algorithm asked for.
 * - `reported`: `video.currentTime` after the seek settled (the browser's seek position).
 * - `presented`: `mediaTime` of the frame the browser presented, from
 *   `requestVideoFrameCallback`, when the browser provides it. `null` otherwise. Whether it is the
 *   frame's own timestamp depends on the browser; see `FrameRateEstimate.presentedTime`.
 */
export interface FrameCapture {
  requested: number;
  reported: number;
  presented: number | null;
  url: string;
  width: number;
  height: number;
}

export class ExtractionError extends Error {
  constructor(
    message: string,
    readonly code: 'aborted' | 'seek-timeout' | 'decode' | 'disposed' | 'canvas',
  ) {
    super(message);
    this.name = 'ExtractionError';
  }
}

export class VideoLoadError extends Error {
  constructor(
    message: string,
    readonly code: 'unsupported' | 'no-video-track' | 'decode' | 'network' | 'timeout' | 'unknown',
  ) {
    super(message);
    this.name = 'VideoLoadError';
  }
}

/**
 * Records how long a stage took as a User Timing measure (`frameblind:<stage>`), so loading can
 * be profiled with the browser's own tools or `scripts/measure-loading.mjs`.
 */
export function timed(stage: string, start: number): void {
  try {
    performance.measure(`frameblind:${stage}`, { start, end: performance.now() });
  } catch {
    // User Timing is unavailable: nothing to record.
  }
}

/** How far `time` is from the nearest frame a probe sits between, or Infinity without probes. */
function distance(time: number, probes: readonly { frameStart: number }[]): number {
  return Math.min(Infinity, ...probes.map((p) => Math.abs(p.frameStart - time)));
}

const SEEK_TIMEOUT_MS = 6000;
const LOAD_TIMEOUT_MS = 15000;
/** Reported times this close are the same position. */
const SAME_TIME_S = 0.002;
/**
 * Page renders after a seek settles within which the browser presents the frame it seeked to.
 * A frame is presented at a page render, and Chromium presents it at the first or second render
 * after the seek (1,087 of 1,089 captures recorded in CI on Linux; the other two at the third,
 * none later). A busy page can go 800 ms without rendering at all, so the wait counts renders,
 * not milliseconds.
 */
const RENDERS_TO_PRESENT = 4;

/**
 * Whether a presented frame reported during or after a seek belongs to an earlier position
 * instead of the one seeked to. The callback for a seek is registered before it starts, so the
 * browser can still report the frame of the position before it: a frame it had not presented
 * yet when a busy page last rendered (seen in Chromium), an earlier seek's frame while ours is
 * still seeking (Firefox), the previous position once ours has settled (WebKit), or the target
 * of a seek that was superseded (`abandoned`). Such a frame is nearer that position than the one
 * seeked to. `video.seeking` alone does not tell them apart: Chromium often presents the new
 * frame before `seeked` fires.
 */
export function fromEarlierPosition(
  mediaTime: number,
  target: number,
  previous: number,
  seeking: boolean,
  abandoned: number | null = null,
): boolean {
  if (abandoned !== null && Math.abs(mediaTime - abandoned) < Math.abs(mediaTime - target)) {
    return true;
  }
  const nearerPrevious = Math.abs(mediaTime - previous) < Math.abs(mediaTime - target);
  return nearerPrevious && (seeking || Math.abs(mediaTime - previous) <= SAME_TIME_S);
}

/**
 * Resolves when `presented` is called back, after `RENDERS_TO_PRESENT` page renders without
 * that, or when the wait cannot end in a presentation: the page is hidden (it renders nothing),
 * a signal fires, or no page render arrives for as long as a seek may take. Never sooner because
 * the page is busy: until it renders, the browser has had no chance to present the frame.
 */
function presentation(
  onPresented: (presented: () => void) => void,
  signals: (AbortSignal | undefined)[],
): Promise<void> {
  return new Promise((resolve) => {
    const live = signals.filter((s): s is AbortSignal => !!s);
    let renders = 0;
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const finish = () => {
      if (done) return;
      done = true;
      if (frame) cancelAnimationFrame(frame);
      clearTimeout(timer);
      document.removeEventListener?.('visibilitychange', onVisibility);
      live.forEach((s) => s.removeEventListener('abort', finish));
      resolve();
    };
    const onVisibility = () => {
      if (hidden()) finish();
    };
    const onRender = () => {
      frame = 0;
      if (++renders >= RENDERS_TO_PRESENT) finish();
      else frame = requestAnimationFrame(onRender);
    };
    onPresented(finish);
    if (done) return;
    if (typeof requestAnimationFrame !== 'function' || hidden() || live.some((s) => s.aborted)) {
      return finish();
    }
    frame = requestAnimationFrame(onRender);
    document.addEventListener?.('visibilitychange', onVisibility);
    live.forEach((s) => s.addEventListener('abort', finish));
    timer = setTimeout(finish, SEEK_TIMEOUT_MS);
  });
}

type RvfcVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    cb: (now: number, metadata: { mediaTime: number; presentedFrames?: number }) => void,
  ) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

function describeMediaError(video: HTMLVideoElement): VideoLoadError {
  const err = video.error;
  switch (err?.code) {
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return new VideoLoadError(
        'This browser cannot play the file: the container or codec is not supported.',
        'unsupported',
      );
    case MediaError.MEDIA_ERR_DECODE:
      return new VideoLoadError(
        'The video could not be decoded. The file may be corrupt.',
        'decode',
      );
    case MediaError.MEDIA_ERR_NETWORK:
      return new VideoLoadError('The file could not be read.', 'network');
    default:
      return new VideoLoadError(err?.message || 'The video could not be loaded.', 'unknown');
  }
}

/**
 * Resolves with the first of `events` to fire, `'timeout'`, or `'aborted'` as soon as any of
 * `signals` fires. Listeners and the timer are always removed.
 */
function once(
  target: EventTarget,
  events: string[],
  timeoutMs: number,
  signals: (AbortSignal | undefined)[] = [],
): Promise<string> {
  return new Promise((resolve) => {
    const live = signals.filter((s): s is AbortSignal => !!s);
    if (live.some((s) => s.aborted)) return resolve('aborted');
    const done = (name: string) => {
      clearTimeout(timer);
      events.forEach((e) => target.removeEventListener(e, handlers[e]!));
      live.forEach((s) => s.removeEventListener('abort', abort));
      resolve(name);
    };
    const abort = () => done('aborted');
    const handlers: Record<string, () => void> = {};
    events.forEach((e) => {
      handlers[e] = () => done(e);
      target.addEventListener(e, handlers[e]!);
    });
    live.forEach((s) => s.addEventListener('abort', abort));
    const timer = setTimeout(() => done('timeout'), timeoutMs);
  });
}

/** Opens a detached, muted <video> for `url` and waits until a frame can be drawn. */
export async function openVideoElement(url: string): Promise<HTMLVideoElement> {
  const t0 = performance.now();
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    const result = await once(video, ['loadeddata', 'error'], LOAD_TIMEOUT_MS);
    if (result === 'error') throw describeMediaError(video);
    if (result === 'timeout') {
      throw new VideoLoadError('Timed out while reading the video.', 'timeout');
    }
  }
  if (!video.videoWidth || !video.videoHeight) {
    throw new VideoLoadError(
      'No decodable video track was found. The video codec is probably not supported by this browser.',
      'no-video-track',
    );
  }
  // Some files (e.g. MediaRecorder WebM) report an infinite duration until seeked to the end.
  if (!Number.isFinite(video.duration)) {
    video.currentTime = Number.MAX_SAFE_INTEGER;
    await once(video, ['durationchange', 'error'], 4000);
    video.currentTime = 0;
    await once(video, ['seeked', 'error'], 4000);
  }
  if (!Number.isFinite(video.duration) || video.duration <= 0) {
    throw new VideoLoadError('The video does not report a usable duration.', 'unknown');
  }
  if (!drawsToCanvas(video)) renderInvisibly(video);
  timed('open', t0);
  return video;
}

/** Elements `renderInvisibly` put in the page, which `unloadVideo` must take out again. */
const parkedInPage = new WeakSet<HTMLVideoElement>();

/**
 * False when drawing the element to a canvas leaves it untouched. WebKit's Linux ports
 * (WebKitGTK, WPE) do this for a video that is not being rendered: detached, `display: none`,
 * `visibility: hidden` or outside the viewport. Every capture would then be an empty picture.
 * This is observed, not inferred from the browser's name.
 */
function drawsToCanvas(video: HTMLVideoElement): boolean {
  const probe = document.createElement('canvas');
  probe.width = 8;
  probe.height = 8;
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  if (!ctx) return true;
  try {
    ctx.drawImage(video, 0, 0, 8, 8);
    const { data } = ctx.getImageData(0, 0, 8, 8);
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) return true;
    return false;
  } catch {
    return true;
  }
}

/**
 * Puts the element in the page where it is rendered but cannot be seen, reached or heard:
 * one transparent pixel in the corner. `unloadVideo` takes it out again.
 */
function renderInvisibly(video: HTMLVideoElement): void {
  parkedInPage.add(video);
  video.setAttribute('aria-hidden', 'true');
  video.tabIndex = -1;
  video.style.cssText =
    'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
  document.body.appendChild(video);
}

export interface FrameRateEstimate {
  fps: number | null;
  framePeriod: number | null;
  framesObserved: number;
  /** `pending` while the measurement has not finished; `unavailable` when it gave no estimate. */
  method: 'requestVideoFrameCallback' | 'unavailable' | 'pending';
  /** Whether `FrameCapture.presented` is the presented frame's timestamp in this browser. */
  presentedTime: PresentedTimeCheck;
  /** Playback was seen to skip frames, so no rate was taken from it. */
  skippedFrames?: boolean;
}

/** Releases an element's media so the browser can free its decoder and buffered data. */
export function unloadVideo(video: HTMLVideoElement): void {
  video.pause();
  video.removeAttribute('src');
  video.load();
  if (parkedInPage.delete(video)) video.remove();
}

/**
 * Serialises seeks on a private <video> so playback in the UI is never disturbed.
 *
 * The element and its decoder cost far more memory than anything else a document holds, so an
 * extractor can be told to let them go once it has been idle (`parkWhenIdle`). The next
 * capture reopens the same URL; nothing about the captures changes.
 */
export class FrameExtractor {
  private endFrameAt: Promise<number | null> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private disposed = false;
  private readonly canvas = document.createElement('canvas');
  private video: RvfcVideo | null;
  private queued = 0;
  private idleMs: number | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  /** When work was last queued or finished. */
  private lastWork = 0;
  /** Fires on dispose, so a wait in progress ends with the extractor. */
  private readonly lifetime = new AbortController();
  /** Where a cancelled capture left the decoder seeking to, until a later seek settles. */
  private abandoned: number | null = null;
  readonly duration: number;
  readonly width: number;
  readonly height: number;

  constructor(
    video: HTMLVideoElement,
    private readonly url: string,
  ) {
    this.video = video;
    this.duration = video.duration;
    this.width = video.videoWidth;
    this.height = video.videoHeight;
  }

  static async open(url: string): Promise<FrameExtractor> {
    return new FrameExtractor(await openVideoElement(url), url);
  }

  /** True while no decoder is held. */
  get parked(): boolean {
    return this.video === null;
  }

  /**
   * Releases the decoder after `ms` with no work queued, or keeps it for good with `null`.
   * Work already queued always finishes first.
   */
  parkWhenIdle(ms: number | null): void {
    this.idleMs = ms;
    this.scheduleIdle();
  }

  /** Queues a capture. Rejects with ExtractionError (code `aborted`) if the signal fires first. */
  capture(time: number, maxDimension: number, signal?: AbortSignal): Promise<FrameCapture> {
    return this.enqueue(() => this.captureNow(time, maxDimension, signal));
  }

  /** The frame at `time` at the video's own resolution, as a lossless PNG for export. */
  captureStill(time: number, signal?: AbortSignal): Promise<FrameCapture> {
    return this.enqueue(() => this.captureNow(time, Infinity, signal, 'image/png'));
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    this.queued++;
    this.lastWork = performance.now();
    clearTimeout(this.idleTimer);
    const run = this.chain.then(work);
    this.chain = run
      .catch(() => undefined)
      .then(() => {
        this.queued--;
        this.lastWork = performance.now();
        this.scheduleIdle();
      });
    return run;
  }

  /**
   * Resolves once no work has been queued or running for `ms`, or at once when disposed. A pool
   * hands over one capture at a time, so a short gap between two of them does not count.
   */
  whenQuiet(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const check = () => {
        const rest = this.queued > 0 ? ms : ms - (performance.now() - this.lastWork);
        if (this.disposed || rest <= 0) resolve();
        else setTimeout(check, Math.max(20, rest));
      };
      check();
    });
  }

  private scheduleIdle(): void {
    clearTimeout(this.idleTimer);
    if (this.idleMs === null || this.queued > 0 || this.disposed || !this.video) return;
    this.idleTimer = setTimeout(() => {
      if (this.queued > 0 || !this.video) return;
      unloadVideo(this.video);
      this.video = null;
    }, this.idleMs);
  }

  /** The element, reopened first if it was parked. */
  private async element(): Promise<RvfcVideo> {
    if (this.disposed) throw new ExtractionError('Extractor was disposed.', 'disposed');
    if (!this.video) {
      let video: HTMLVideoElement;
      try {
        video = await openVideoElement(this.url);
      } catch {
        throw new ExtractionError('The video could not be reopened.', 'decode');
      }
      if (this.disposed) {
        unloadVideo(video);
        throw new ExtractionError('Extractor was disposed.', 'disposed');
      }
      this.video = video;
    }
    return this.video;
  }

  /**
   * Estimates the frame rate by briefly playing the private element and
   * measuring the spacing of presented frames. This is a measurement of what
   * the browser presented, not container metadata.
   */
  estimateFrameRate(): Promise<FrameRateEstimate> {
    return this.enqueue(() => this.estimateNow());
  }

  /**
   * The presented timestamp of the frame a seek to the clip's end shows, when a second seek just
   * before the end shows the same one. An audio track can make a clip outlast its video, and then
   * this is the last video frame, held to the end. Null when the browser presents no frame there,
   * echoes the requested time, or the two disagree. Measured once.
   */
  endFrame(): Promise<number | null> {
    this.endFrameAt ??= this.enqueue(async () => {
      if (this.disposed) return null;
      const video = await this.element();
      if (!video.requestVideoFrameCallback) return null;
      const end = this.duration;
      const first = await this.presentedAt(video, end);
      if (first === null || this.disposed) return null;
      const again = await this.presentedAt(video, (first + end) / 2);
      return again !== null && Math.abs(again - first) <= SAME_TIME_S ? first : null;
    }).catch(() => null);
    return this.endFrameAt;
  }

  dispose(): void {
    this.disposed = true;
    this.lifetime.abort();
    clearTimeout(this.idleTimer);
    if (this.video) unloadVideo(this.video);
    this.video = null;
    this.canvas.width = 0;
    this.canvas.height = 0;
  }

  private async estimateNow(): Promise<FrameRateEstimate> {
    const none: FrameRateEstimate = {
      fps: null,
      framePeriod: null,
      framesObserved: 0,
      method: 'unavailable',
      presentedTime: 'unchecked',
    };
    if (this.disposed) return none;
    const video = await this.element();
    if (!video.requestVideoFrameCallback) return none;
    const t0 = performance.now();
    const times: PresentedFrame[] = [];
    let handle = 0;
    let stop = false;
    const collect = (_now: number, md: { mediaTime: number; presentedFrames?: number }) => {
      times.push({ mediaTime: md.mediaTime, presentedFrames: md.presentedFrames });
      if (!stop && times.length < 24) handle = video.requestVideoFrameCallback!(collect);
    };
    handle = video.requestVideoFrameCallback(collect);
    try {
      await video.play();
      const deadline = performance.now() + 1500;
      while (times.length < 24 && performance.now() < deadline && !video.ended && !this.disposed) {
        await new Promise((r) => setTimeout(r, 40));
      }
    } catch {
      // Autoplay blocked or playback failed: no estimate.
    } finally {
      stop = true;
      video.cancelVideoFrameCallback?.(handle);
      video.pause();
      timed('frame-rate', t0);
    }
    const period = framePeriodFrom(times);
    const planned = probeTimes(times, period);
    // Chromium can report a frame left over from playback for the first seek after it. A seek to
    // the played frame farthest from the probes lets that pass before any probe or capture.
    const settle = [times[0], times.at(-1)]
      .filter((f): f is PresentedFrame => !!f)
      .map((f) => f.mediaTime)
      .sort((a, b) => distance(b, planned) - distance(a, planned))[0];
    if (settle !== undefined && !this.disposed) await this.presentedAt(video, settle);
    const probes: PresentedProbe[] = [];
    for (const p of planned) {
      if (this.disposed) break;
      probes.push({ ...p, presented: await this.presentedAt(video, p.requested) });
    }
    const presentedTime = classifyPresentedTimes(probes);
    // A probe that found a frame playback skipped means the period measured is not the clip's.
    if (period === null) return { ...none, framesObserved: times.length, presentedTime };
    if (probesFoundSkippedFrames(probes))
      return { ...none, framesObserved: times.length, presentedTime, skippedFrames: true };
    return {
      fps: 1 / period,
      framePeriod: period,
      framesObserved: times.length,
      method: 'requestVideoFrameCallback',
      presentedTime,
    };
  }

  /**
   * Seeks to `time` and returns the `mediaTime` reported for the frame presented, if any. A
   * callback can still arrive for the previous position: Firefox reports an earlier seek's frame
   * while ours is still seeking, and WebKit can report the previous position after it. Neither
   * is an answer for ours.
   */
  private async presentedAt(video: RvfcVideo, time: number): Promise<number | null> {
    const previous = video.currentTime;
    let presented: number | null = null;
    let resolvePresented: (() => void) | null = null;
    let handle = 0;
    const watch = () => {
      handle = video.requestVideoFrameCallback!((_now, md) => {
        if (fromEarlierPosition(md.mediaTime, time, previous, video.seeking)) return watch();
        presented = md.mediaTime;
        resolvePresented?.();
      });
    };
    watch();
    try {
      video.currentTime = time;
      while (video.seeking) {
        const result = await once(video, ['seeked', 'error'], SEEK_TIMEOUT_MS, [
          this.lifetime.signal,
        ]);
        if (result !== 'seeked') return null;
      }
      if (presented === null) {
        await presentation((done) => (resolvePresented = done), [this.lifetime.signal]);
      }
      return presented;
    } finally {
      video.cancelVideoFrameCallback?.(handle);
    }
  }

  private async captureNow(
    time: number,
    maxDimension: number,
    signal?: AbortSignal,
    type: 'image/jpeg' | 'image/png' = 'image/jpeg',
  ): Promise<FrameCapture> {
    const check = () => {
      if (this.disposed) throw new ExtractionError('Extractor was disposed.', 'disposed');
      if (signal?.aborted) throw new ExtractionError('Capture was cancelled.', 'aborted');
    };
    check();
    const video = await this.element();
    check();
    const target = clamp(time, 0, this.duration);

    // A cancelled capture may have left the decoder mid-seek. Setting `currentTime` supersedes
    // that seek, but a frame from it can still be presented before ours.
    const stale = video.seeking ? this.abandoned : null;
    const previous = video.currentTime;
    let presented: number | null = null;
    let handle: number | null = null;
    let onPresented: (() => void) | null = null;
    const watch = () => {
      if (!video.requestVideoFrameCallback) return;
      handle = video.requestVideoFrameCallback((_now, md) => {
        handle = null;
        // A frame of an earlier position is not ours: keep waiting for our own.
        if (fromEarlierPosition(md.mediaTime, target, previous, video.seeking, stale)) {
          return watch();
        }
        presented = md.mediaTime;
        onPresented?.();
      });
    };
    watch();
    const t0 = performance.now();
    let t1 = t0;
    try {
      video.currentTime = target;
      // More than one `seeked` can arrive when a seek was superseded: wait until none is pending.
      while (video.seeking) {
        const result = await once(video, ['seeked', 'error'], SEEK_TIMEOUT_MS, [
          signal,
          this.lifetime.signal,
        ]);
        if (result === 'aborted') {
          if (video.seeking) this.abandoned = target;
          check();
        }
        if (result === 'timeout') {
          throw new ExtractionError(`Seek to ${target.toFixed(3)} s timed out.`, 'seek-timeout');
        }
        if (result === 'error') {
          throw new ExtractionError('The video failed to decode at this position.', 'decode');
        }
      }
      this.abandoned = null;
      check();
      t1 = performance.now();
      timed('seek', t0);
      if (handle !== null && presented === null) {
        await presentation((done) => (onPresented = done), [signal, this.lifetime.signal]);
        check();
      }
    } finally {
      if (handle !== null) video.cancelVideoFrameCallback?.(handle);
    }

    const t2 = performance.now();
    timed('present-wait', t1);
    const scale = Math.min(1, maxDimension / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = this.canvas;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new ExtractionError('Canvas 2D is unavailable.', 'canvas');
    ctx.drawImage(video, 0, 0, width, height);
    const reported = video.currentTime;
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, type, type === 'image/jpeg' ? 0.86 : undefined),
    );
    timed('encode', t2);
    if (!blob) throw new ExtractionError('The frame could not be encoded.', 'canvas');
    if (this.disposed || signal?.aborted) {
      throw new ExtractionError('Capture was cancelled.', signal?.aborted ? 'aborted' : 'disposed');
    }
    return { requested: time, reported, presented, url: URL.createObjectURL(blob), width, height };
  }
}
