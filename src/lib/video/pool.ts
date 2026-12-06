import { ExtractionError, type FrameCapture } from './extractor';

/** Anything that can extract a frame: a `FrameExtractor`, or one priority level of a pool. */
export interface FrameSource {
  capture(time: number, maxDimension: number, signal?: AbortSignal): Promise<FrameCapture>;
}

/** Lower runs first. */
export const PRIORITY = {
  /** The frame being inspected or dragged: someone is waiting on exactly this one. */
  focus: 0,
  /** Sampled frames. */
  sample: 1,
  /** Film frames, which only give orientation. */
  context: 2,
} as const;

/** Times this close together are the same frame for ordering. */
const SAME_TIME_S = 1e-6;

interface Job {
  time: number;
  maxDimension: number;
  signal: AbortSignal | undefined;
  priority: number;
  /** Order of arrival, the last resort when nothing else distinguishes two requests. */
  seq: number;
  resolve: (capture: FrameCapture) => void;
  reject: (error: unknown) => void;
  onAbort: (() => void) | null;
}

/**
 * Shares a document's decoders between everything that wants frames from it.
 *
 * Each decoder seeks one frame at a time, and a seek costs the same whoever asked. So every
 * idle decoder takes the most urgent request waiting. Urgency is a priority first — focus
 * before samples before film — then nearness to the moment under inspection: the frame the
 * playhead or selection sits on is more likely to be looked at next than one far from it, and
 * near frames of the two strategies interleave instead of one lane finishing before the other
 * starts. Arrival order decides only what neither does.
 *
 * A request matching a hot time — the selected or pointed-at sample — is served as if it were
 * a focus request, without being taken out of the queue and back in: reordering never cancels
 * work, so changing the selection costs nothing.
 *
 * Which decoder serves a request does not change the capture.
 */
export class FramePool {
  private workers: FrameSource[] = [];
  private readonly busy = new Set<FrameSource>();
  private readonly queue: Job[] = [];
  private seq = 0;
  /** The moment under inspection: playhead or selection. Null falls back to arrival order. */
  private focusTime: number | null = null;
  /** Times served at focus priority while they are hot. */
  private hotTimes: readonly number[] = [];
  /** While paused, no new work is started. Work in progress finishes; the queue waits. */
  private paused = false;

  /** Replaces the decoders. Work a removed decoder already started is left to finish. */
  setWorkers(workers: readonly FrameSource[]): void {
    this.workers = [...workers];
    this.pump();
  }

  /** The moment waiting requests are ordered around. Cheap to change: nothing is requeued. */
  setFocusTime(time: number | null): void {
    this.focusTime = time;
  }

  /** Times that count as focus work while they wait in the queue. */
  setHotTimes(times: readonly number[]): void {
    this.hotTimes = times;
  }

  /** Stops or resumes starting work. Used when a document goes to the background and back. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) this.pump();
  }

  /** Captures waiting or running. Background work such as the picture change scan waits for 0. */
  get pending(): number {
    return this.queue.length + this.busy.size;
  }

  /** A source whose requests all run at `priority`. */
  at(priority: number): FrameSource {
    return {
      capture: (time, maxDimension, signal) => this.capture(time, maxDimension, signal, priority),
    };
  }

  capture(
    time: number,
    maxDimension: number,
    signal?: AbortSignal,
    priority: number = PRIORITY.sample,
  ): Promise<FrameCapture> {
    return new Promise((resolve, reject) => {
      const cancelled = () => new ExtractionError('Capture was cancelled.', 'aborted');
      if (signal?.aborted) return reject(cancelled());
      const job: Job = {
        time,
        maxDimension,
        signal,
        priority,
        seq: this.seq++,
        resolve,
        reject,
        onAbort: null,
      };
      // A request still waiting leaves the queue the moment it is cancelled.
      job.onAbort = () => {
        const i = this.queue.indexOf(job);
        if (i < 0) return;
        this.queue.splice(i, 1);
        reject(cancelled());
      };
      signal?.addEventListener('abort', job.onAbort);
      this.queue.push(job);
      this.pump();
    });
  }

  /** How soon a waiting job should run: lower first. */
  private rank(job: Job): [number, number, number] {
    const hot = this.hotTimes.some((t) => Math.abs(t - job.time) <= SAME_TIME_S);
    const priority = hot ? Math.min(job.priority, PRIORITY.focus) : job.priority;
    const distance = this.focusTime === null ? 0 : Math.abs(job.time - this.focusTime);
    return [priority, distance, job.seq];
  }

  private pump(): void {
    if (this.paused) return;
    for (const worker of this.workers) {
      if (this.queue.length === 0) return;
      if (this.busy.has(worker)) continue;
      let next = 0;
      let best = this.rank(this.queue[0]!);
      for (let i = 1; i < this.queue.length; i++) {
        const rank = this.rank(this.queue[i]!);
        if (rank[0] < best[0] || (rank[0] === best[0] && rank[1] < best[1])) {
          next = i;
          best = rank;
        }
      }
      const job = this.queue.splice(next, 1)[0]!;
      if (job.onAbort) job.signal?.removeEventListener('abort', job.onAbort);
      this.busy.add(worker);
      worker
        .capture(job.time, job.maxDimension, job.signal)
        .then(job.resolve, job.reject)
        .finally(() => {
          this.busy.delete(worker);
          this.pump();
        });
    }
  }
}
