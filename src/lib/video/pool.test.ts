import { describe, expect, it } from 'vitest';
import { ExtractionError, type FrameCapture } from './extractor';
import { FramePool, PRIORITY, type FrameSource } from './pool';

/** A decoder whose captures finish only when the test says so. */
function fakeWorker(name: string, log: string[]) {
  const open: { time: number; finish: () => void; fail: (e: unknown) => void }[] = [];
  const source: FrameSource = {
    capture: (time, _max, signal) =>
      new Promise<FrameCapture>((resolve, reject) => {
        log.push(`${name}:${time}`);
        signal?.addEventListener('abort', () =>
          reject(new ExtractionError('Capture was cancelled.', 'aborted')),
        );
        open.push({
          time,
          finish: () =>
            resolve({
              requested: time,
              reported: time,
              presented: time,
              url: '',
              width: 1,
              height: 1,
            }),
          fail: reject,
        });
      }),
  };
  const finish = () => open.shift()!.finish();
  return { source, finish, open };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('FramePool', () => {
  it('gives each decoder one capture at a time and uses every idle decoder', async () => {
    const log: string[] = [];
    const a = fakeWorker('a', log);
    const b = fakeWorker('b', log);
    const pool = new FramePool();
    pool.setWorkers([a.source, b.source]);
    const all = [1, 2, 3, 4].map((t) => pool.capture(t, 160));
    expect(log).toEqual(['a:1', 'b:2']);
    b.finish();
    await tick();
    expect(log).toEqual(['a:1', 'b:2', 'b:3']);
    a.finish();
    await tick();
    b.finish();
    a.finish();
    expect((await Promise.all(all)).map((c) => c.requested)).toEqual([1, 2, 3, 4]);
  });

  it('starts sampled frames before film frames that were asked for earlier', async () => {
    const log: string[] = [];
    const a = fakeWorker('a', log);
    const pool = new FramePool();
    pool.setWorkers([a.source]);
    void pool.capture(10, 200, undefined, PRIORITY.context);
    void pool.capture(11, 200, undefined, PRIORITY.context);
    void pool.capture(1, 160, undefined, PRIORITY.sample);
    void pool.capture(2, 160, undefined, PRIORITY.sample);
    void pool.capture(5, 960, undefined, PRIORITY.focus);
    for (let i = 0; i < 4; i++) {
      a.finish();
      await tick();
    }
    // The first film frame had already started; nothing interrupts a seek in progress.
    expect(log).toEqual(['a:10', 'a:5', 'a:1', 'a:2', 'a:11']);
  });

  it('drops a cancelled request from the queue without spending a seek on it', async () => {
    const log: string[] = [];
    const a = fakeWorker('a', log);
    const pool = new FramePool();
    pool.setWorkers([a.source]);
    const first = pool.capture(1, 160);
    const controller = new AbortController();
    const second = pool.capture(2, 160, controller.signal);
    const third = pool.capture(3, 160);
    controller.abort();
    await expect(second).rejects.toMatchObject({ code: 'aborted' });
    a.finish();
    await first;
    await tick();
    expect(log).toEqual(['a:1', 'a:3']);
    a.finish();
    await third;
  });

  it('rejects at once when the signal has already fired', async () => {
    const pool = new FramePool();
    const controller = new AbortController();
    controller.abort();
    await expect(pool.capture(1, 160, controller.signal)).rejects.toMatchObject({
      code: 'aborted',
    });
  });

  it('frees the decoder when a running capture is cancelled or fails', async () => {
    const log: string[] = [];
    const a = fakeWorker('a', log);
    const pool = new FramePool();
    pool.setWorkers([a.source]);
    const controller = new AbortController();
    const first = pool.capture(1, 160, controller.signal);
    const second = pool.capture(2, 160);
    controller.abort();
    await expect(first).rejects.toMatchObject({ code: 'aborted' });
    await tick();
    expect(log).toEqual(['a:1', 'a:2']);
    a.open[1]!.fail(new ExtractionError('The video failed to decode at this position.', 'decode'));
    await expect(second).rejects.toMatchObject({ code: 'decode' });
    void pool.capture(3, 160);
    await tick();
    expect(log).toEqual(['a:1', 'a:2', 'a:3']);
  });

  it('holds requests until a decoder arrives, and uses one added later', async () => {
    const log: string[] = [];
    const a = fakeWorker('a', log);
    const b = fakeWorker('b', log);
    const pool = new FramePool();
    void pool.capture(1, 160);
    void pool.capture(2, 160);
    expect(log).toEqual([]);
    pool.setWorkers([a.source]);
    expect(log).toEqual(['a:1']);
    pool.setWorkers([a.source, b.source]);
    expect(log).toEqual(['a:1', 'b:2']);
  });

  it('serves waiting samples nearest the focus time first, however they arrived', async () => {
    const log: string[] = [];
    const a = fakeWorker('a', log);
    const pool = new FramePool();
    pool.setWorkers([a.source]);
    pool.setFocusTime(9.5);
    void pool.capture(1, 160);
    void pool.capture(2, 160);
    for (const t of [3, 5, 8, 10, 12]) void pool.capture(t, 160);
    expect(log).toEqual(['a:1']);
    a.finish();
    await tick();
    expect(log).toEqual(['a:1', 'a:10']);
    a.finish();
    await tick();
    expect(log).toEqual(['a:1', 'a:10', 'a:8']);
  });

  it('orders around the playhead only within one priority level', async () => {
    const log: string[] = [];
    const a = fakeWorker('a', log);
    const b = fakeWorker('b', log);
    const pool = new FramePool();
    pool.setWorkers([a.source, b.source]);
    pool.setFocusTime(9);
    void pool.capture(1, 160);
    void pool.capture(2, 160);
    // A film frame close to the focus never overtakes a sample far from it.
    void pool.capture(9, 200, undefined, PRIORITY.context);
    void pool.capture(12, 160, undefined, PRIORITY.sample);
    a.finish();
    b.finish();
    await tick();
    expect(log).toEqual(['a:1', 'b:2', 'a:12', 'b:9']);
  });

  it('serves a hot sample like a focus frame without requeuing it', async () => {
    const log: string[] = [];
    const a = fakeWorker('a', log);
    const pool = new FramePool();
    pool.setWorkers([a.source]);
    void pool.capture(1, 160);
    void pool.capture(2, 160, undefined, PRIORITY.sample);
    void pool.capture(7, 160, undefined, PRIORITY.sample);
    pool.setHotTimes([7]);
    a.finish();
    await tick();
    expect(log).toEqual(['a:1', 'a:7']);
    // Cooling it again does not cancel or re-order work already waiting behind it.
    pool.setHotTimes([]);
    a.finish();
    await tick();
    expect(log).toEqual(['a:1', 'a:7', 'a:2']);
  });

  it('starts no new work while paused, finishes work in progress, resumes where it stopped', async () => {
    const log: string[] = [];
    const a = fakeWorker('a', log);
    const pool = new FramePool();
    pool.setWorkers([a.source]);
    void pool.capture(1, 160);
    void pool.capture(2, 160);
    void pool.capture(3, 160);
    pool.setPaused(true);
    a.finish();
    await tick();
    expect(log).toEqual(['a:1']);
    // Requests made while paused wait too, instead of being dropped.
    void pool.capture(4, 160);
    await tick();
    expect(log).toEqual(['a:1']);
    pool.setPaused(false);
    await tick();
    expect(log).toEqual(['a:1', 'a:2']);
  });

  it('counts captures waiting or running as pending', async () => {
    const a = fakeWorker('a', []);
    const pool = new FramePool();
    pool.setWorkers([a.source]);
    expect(pool.pending).toBe(0);
    const ctl = new AbortController();
    void pool.capture(1, 160);
    void pool.capture(2, 160, ctl.signal).catch(() => undefined);
    expect(pool.pending).toBe(2);
    ctl.abort();
    await tick();
    expect(pool.pending).toBe(1);
    a.finish();
    await tick();
    expect(pool.pending).toBe(0);
  });

  it('keeps arrival order when no focus time is set', async () => {
    const log: string[] = [];
    const a = fakeWorker('a', log);
    const pool = new FramePool();
    pool.setWorkers([a.source]);
    void pool.capture(1, 160);
    for (const t of [9, 3, 7]) void pool.capture(t, 160);
    for (let i = 0; i < 3; i++) {
      a.finish();
      await tick();
    }
    expect(log).toEqual(['a:1', 'a:9', 'a:3', 'a:7']);
  });
});
