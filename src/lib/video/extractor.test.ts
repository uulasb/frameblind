import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExtractionError, FrameExtractor, fromEarlierPosition } from './extractor';

/**
 * A stand-in for the private <video>: a seek starts when `currentTime` is set and finishes only
 * when the test says so, which is what a slow decoder looks like to the extractor.
 */
class FakeVideo extends EventTarget {
  duration = 60;
  videoWidth = 640;
  videoHeight = 360;
  seeking = false;
  seeks: number[] = [];
  unloaded = false;
  private at = 0;
  private frame: ((now: number, md: { mediaTime: number }) => void) | null = null;

  get currentTime() {
    return this.at;
  }
  set currentTime(t: number) {
    this.at = t;
    this.seeking = true;
    this.seeks.push(t);
  }
  requestVideoFrameCallback(cb: (now: number, md: { mediaTime: number }) => void) {
    this.frame = cb;
    return 1;
  }
  cancelVideoFrameCallback() {
    this.frame = null;
  }
  /** The decoder presents a frame, then reports the seek as finished. */
  finishSeek(mediaTime = this.at) {
    this.present(mediaTime);
    this.settleSeek();
  }
  /** The seek finishes before the page has rendered, so no frame has been presented yet. */
  settleSeek() {
    this.seeking = false;
    this.dispatchEvent(new Event('seeked'));
  }
  present(mediaTime: number) {
    const cb = this.frame;
    this.frame = null;
    cb?.(0, { mediaTime });
  }
  pause() {}
  removeAttribute() {}
  load() {
    this.unloaded = true;
  }
}

const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => 'resolved',
    (e: unknown) => (e instanceof ExtractionError ? e.code : String(e)),
  );

describe('FrameExtractor cancellation', () => {
  let video: FakeVideo;
  let extractor: FrameExtractor;

  beforeEach(() => {
    vi.useFakeTimers();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: () => undefined }),
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['x'])),
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    let n = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:frame-${n++}`);
    video = new FakeVideo();
    extractor = new FrameExtractor(video as unknown as HTMLVideoElement, 'blob:clip');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('captures in order, one seek at a time', async () => {
    const a = extractor.capture(1, 320);
    const b = extractor.capture(2, 320);
    await settle();
    expect(video.seeks).toEqual([1]);
    video.finishSeek();
    await expect(a).resolves.toMatchObject({ requested: 1, reported: 1, presented: 1 });
    await settle();
    expect(video.seeks).toEqual([1, 2]);
    video.finishSeek();
    await expect(b).resolves.toMatchObject({ requested: 2, reported: 2, presented: 2 });
  });

  it('a capture cancelled mid-seek rejects at once and lets the next one start', async () => {
    const stop = new AbortController();
    const cancelled = codeOf(extractor.capture(1, 320, stop.signal));
    const next = extractor.capture(2, 320);
    await settle();
    expect(video.seeks).toEqual([1]);

    stop.abort();
    // No timer has advanced: nothing waited for the seek or its timeout.
    await expect(cancelled).resolves.toBe('aborted');
    await settle();
    expect(video.seeks).toEqual([1, 2]);

    video.finishSeek();
    await expect(next).resolves.toMatchObject({ requested: 2, reported: 2, presented: 2 });
  });

  it('a frame presented for the abandoned seek is not reported as the next capture', async () => {
    const stop = new AbortController();
    const cancelled = codeOf(extractor.capture(1, 320, stop.signal));
    const next = extractor.capture(30, 320);
    await settle();
    stop.abort();
    await cancelled;
    await settle();
    expect(video.seeks).toEqual([1, 30]);

    // The decoder was already presenting the frame at 1 s when the new seek superseded it.
    video.present(1);
    video.finishSeek(30);
    const capture = await next;
    expect(capture.reported).toBe(30);
    expect(capture.presented).toBe(30);
  });

  it('many cancelled captures clear without waiting on each other', async () => {
    const stop = new AbortController();
    const cancelled = [1, 2, 3, 4, 5].map((t) => codeOf(extractor.capture(t, 320, stop.signal)));
    const wanted = extractor.capture(9, 320);
    await settle();
    stop.abort();
    await expect(Promise.all(cancelled)).resolves.toEqual(Array(5).fill('aborted'));
    await settle();
    // Only the one that had started ever touched the decoder.
    expect(video.seeks).toEqual([1, 9]);
    video.finishSeek();
    await expect(wanted).resolves.toMatchObject({ requested: 9 });
  });

  it('disposing mid-seek rejects the capture at once and releases the decoder', async () => {
    const pending = codeOf(extractor.capture(1, 320));
    const queued = codeOf(extractor.capture(2, 320));
    await settle();
    extractor.dispose();
    await expect(pending).resolves.toBe('disposed');
    await expect(queued).resolves.toBe('disposed');
    expect(video.unloaded).toBe(true);
    expect(video.seeks).toEqual([1]);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('is quiet only once no capture has been queued or running for the given time', async () => {
    let quiet = false;
    const first = extractor.capture(1, 96);
    void extractor.whenQuiet(400).then(() => (quiet = true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(quiet).toBe(false);
    video.finishSeek();
    await first;
    // The next capture arrives within the quiet time, as a pool's does.
    await vi.advanceTimersByTimeAsync(200);
    const second = extractor.capture(2, 96);
    await vi.advanceTimersByTimeAsync(300);
    expect(quiet).toBe(false);
    video.finishSeek();
    await second;
    await vi.advanceTimersByTimeAsync(399);
    expect(quiet).toBe(false);
    await vi.advanceTimersByTimeAsync(30);
    expect(quiet).toBe(true);
  });

  it('a seek that never finishes still times out', async () => {
    const stuck = codeOf(extractor.capture(1, 320));
    await settle();
    await vi.advanceTimersByTimeAsync(6000);
    await expect(stuck).resolves.toBe('seek-timeout');
  });
});

describe('FrameExtractor presented frame times', () => {
  let video: FakeVideo;
  let extractor: FrameExtractor;
  let visibility: 'visible' | 'hidden';
  /** Animation frame callbacks waiting for the next page render. */
  let frames: Map<number, () => void>;

  /** The page renders once: every waiting animation frame callback runs. */
  const render = () => {
    const due = [...frames.values()];
    frames.clear();
    due.forEach((f) => f());
  };

  beforeEach(() => {
    vi.useFakeTimers();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: () => undefined }),
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['x'])),
    };
    visibility = 'visible';
    vi.stubGlobal('document', {
      createElement: () => canvas,
      get visibilityState() {
        return visibility;
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });
    frames = new Map();
    let id = 0;
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => {
      frames.set(++id, f);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (n: number) => frames.delete(n));
    let n = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:frame-${n++}`);
    video = new FakeVideo();
    extractor = new FrameExtractor(video as unknown as HTMLVideoElement, 'blob:clip');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps waiting while the page does not render, and records the frame it then presents', async () => {
    // In CI the page went 283 to 330 ms without rendering after a seek settled; the frame was
    // presented at the first render after that, and a 250 ms wait had already given up.
    let result: { presented: number | null } | null = null;
    void extractor.capture(7.5, 320).then((c) => (result = c));
    await settle();
    video.settleSeek();
    await vi.advanceTimersByTimeAsync(800);
    expect(result).toBeNull();
    video.present(7.5);
    await settle();
    expect(result).toMatchObject({ requested: 7.5, reported: 7.5, presented: 7.5 });
  });

  it('records no presented time once the page has rendered four times without presenting it', async () => {
    let result: { presented: number | null } | null = null;
    void extractor.capture(7.5, 320).then((c) => (result = c));
    await settle();
    video.settleSeek();
    await settle();
    for (let i = 0; i < 3; i++) {
      render();
      await settle();
    }
    expect(result).toBeNull();
    render();
    await settle();
    // No time was invented for it, and no clock decided it.
    expect(result).toMatchObject({ requested: 7.5, reported: 7.5, presented: null });
  });

  it('never records the frame of the previous position as the next capture', async () => {
    // Recorded in CI: the frame of a capture at 2.25 s (2.233 s) was presented only while the
    // next seek, to 1.2 s, was under way, and was taken as the presented frame for 1.2 s.
    const first = extractor.capture(2.25, 320);
    await settle();
    video.settleSeek();
    await settle();
    for (let i = 0; i < 4; i++) {
      render();
      await settle();
    }
    // However long the wait for it was, it ended without the frame.
    await vi.advanceTimersByTimeAsync(300);
    expect((await first).presented).toBeNull();
    const next = extractor.capture(1.2, 320);
    await settle();
    expect(video.seeking).toBe(true);
    video.present(2.233);
    video.finishSeek(1.2);
    expect(await next).toMatchObject({ requested: 1.2, reported: 1.2, presented: 1.2 });
  });

  it('takes its own frame presented before the seek is reported finished', async () => {
    const capture = extractor.capture(2.283, 320);
    await settle();
    video.present(2.267);
    expect(video.seeking).toBe(true);
    video.settleSeek();
    expect(await capture).toMatchObject({ requested: 2.283, presented: 2.267 });
  });

  it('does not wait for a presentation while the page is hidden', async () => {
    visibility = 'hidden';
    const capture = extractor.capture(3, 320);
    await settle();
    video.settleSeek();
    expect(await capture).toMatchObject({ requested: 3, reported: 3, presented: null });
  });

  it('a capture cancelled while waiting for its frame rejects at once', async () => {
    const stop = new AbortController();
    const capture = codeOf(extractor.capture(3, 320, stop.signal));
    await settle();
    video.settleSeek();
    await settle();
    stop.abort();
    await expect(capture).resolves.toBe('aborted');
  });
});

describe('fromEarlierPosition', () => {
  it("rejects the previous position's frame presented while the next seek is under way", () => {
    expect(fromEarlierPosition(2.233, 1.2, 2.25, true)).toBe(true);
  });

  it('accepts the frame seeked to, whether or not the seek is reported finished', () => {
    expect(fromEarlierPosition(1.2, 1.2, 2.25, true)).toBe(false);
    expect(fromEarlierPosition(1.2, 1.2, 2.25, false)).toBe(false);
    // One frame on from the previous position: the new frame is nearer the target.
    expect(fromEarlierPosition(2.267, 2.283, 2.25, true)).toBe(false);
  });

  it('rejects the previous position reported back once the seek has finished', () => {
    expect(fromEarlierPosition(2.25, 7.5, 2.25, false)).toBe(true);
    expect(fromEarlierPosition(2.233, 7.5, 2.25, false)).toBe(false);
  });

  it('rejects the frame of a seek that was superseded', () => {
    expect(fromEarlierPosition(1, 30, 0, false, 1)).toBe(true);
    expect(fromEarlierPosition(30, 30, 0, false, 1)).toBe(false);
  });
});
