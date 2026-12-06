import type { StrategyId } from '../sampling';
import type { Sample } from '../sampling/overrides';
import type { PresentedTimeCheck } from '../video/frameRate';
import type { ProjectMedia } from '../project/format';

export const MANIFEST_FORMAT = 'frameblind-frames';
export const MANIFEST_VERSION = 1;

/** What the browser reported for one exported frame. */
export interface ExportedFrame {
  sample: Sample;
  file: string | null;
  reportedSec: number | null;
  /** The presented frame's `mediaTime`, as the browser reported it. */
  mediaTimeSec: number | null;
  width: number | null;
  height: number | null;
  error?: string;
}

export interface FrameManifest {
  format: typeof MANIFEST_FORMAT;
  version: typeof MANIFEST_VERSION;
  exportedAt: string;
  kind: 'sampled';
  strategy: StrategyId;
  strategyLabel: string;
  config: string;
  media: ProjectMedia;
  presentedTime: PresentedTimeCheck;
  note: string;
  frames: {
    order: number;
    sampleNumber: number;
    file: string | null;
    requestedSec: number;
    algorithmSec: number;
    manual: boolean;
    reportedSec: number | null;
    mediaTimeSec: number | null;
    /** `mediaTimeSec` only where this browser's presented times were checked to be the frame's own. */
    presentedFrameSec: number | null;
    width: number | null;
    height: number | null;
    error: string | null;
  }[];
}

const pad = (n: number, width: number) => String(n).padStart(width, '0');

/** `frames/03_uniform_t0007.250.png`: sample number, lane and requested time, sortable by name. */
export function frameFileName(
  strategy: StrategyId,
  sampleNumber: number,
  time: number,
  count: number,
) {
  return `frames/${pad(sampleNumber, Math.max(2, String(count).length))}_${strategy}_t${time.toFixed(3).padStart(8, '0')}.png`;
}

/** A single frame's file name, telling a sample from a context frame. */
export function singleFrameName(
  videoName: string,
  kind: 'sample' | 'context',
  time: number,
  strategy?: StrategyId,
  sampleNumber?: number,
): string {
  const base = videoName.replace(/\.[^.]+$/, '') || 'video';
  const t = `t${time.toFixed(3)}`;
  return kind === 'sample'
    ? `${base}_sample-${strategy}-${sampleNumber}_${t}.png`
    : `${base}_context_${t}.png`;
}

export function buildManifest(input: {
  strategy: StrategyId;
  strategyLabel: string;
  config: string;
  media: ProjectMedia;
  presentedTime: PresentedTimeCheck;
  frames: ExportedFrame[];
  exportedAt?: Date;
}): FrameManifest {
  const verified = input.presentedTime === 'frame';
  return {
    format: MANIFEST_FORMAT,
    version: MANIFEST_VERSION,
    exportedAt: (input.exportedAt ?? new Date()).toISOString(),
    kind: 'sampled',
    strategy: input.strategy,
    strategyLabel: input.strategyLabel,
    config: input.config,
    media: input.media,
    presentedTime: input.presentedTime,
    note: 'Frames are what this browser drew after seeking to each requested timestamp, at source resolution. Browser seeking is not frame-accurate; compare requestedSec with reportedSec and presentedFrameSec. Only sampled frames are included; no context frames.',
    frames: [...input.frames]
      .sort((a, b) => a.sample.index - b.sample.index)
      .map((f, order) => ({
        order,
        sampleNumber: f.sample.index + 1,
        file: f.file,
        requestedSec: f.sample.time,
        algorithmSec: f.sample.algorithmTime,
        manual: f.sample.manual,
        reportedSec: f.reportedSec,
        mediaTimeSec: f.mediaTimeSec,
        presentedFrameSec: verified ? f.mediaTimeSec : null,
        width: f.width,
        height: f.height,
        error: f.error ?? null,
      })),
  };
}

/** Where each cell of a contact sheet goes: columns chosen so the sheet is near 16:9. */
export function contactLayout(
  count: number,
  frameW: number,
  frameH: number,
  opts: { cellWidth?: number; gap?: number; header?: number; caption?: number } = {},
) {
  const cellWidth = opts.cellWidth ?? 480;
  const gap = opts.gap ?? 16;
  const header = opts.header ?? 72;
  const caption = opts.caption ?? 36;
  const cellHeight = Math.round((cellWidth * frameH) / Math.max(1, frameW));
  let best = 1;
  let bestScore = Infinity;
  for (let cols = 1; cols <= Math.max(1, count); cols++) {
    const rows = Math.ceil(count / cols);
    const w = cols * cellWidth + (cols + 1) * gap;
    const h = header + rows * (cellHeight + caption) + (rows + 1) * gap;
    const score = Math.abs(Math.log(w / h / (16 / 9)));
    if (score < bestScore - 1e-9) {
      best = cols;
      bestScore = score;
    }
  }
  const cols = best;
  const rows = Math.ceil(count / cols);
  return {
    width: cols * cellWidth + (cols + 1) * gap,
    height: header + rows * (cellHeight + caption) + (rows + 1) * gap,
    cols,
    rows,
    cellWidth,
    cellHeight,
    cells: Array.from({ length: count }, (_, i) => ({
      x: gap + (i % cols) * (cellWidth + gap),
      y: header + gap + Math.floor(i / cols) * (cellHeight + caption + gap),
    })),
  };
}

/** The settings behind a lane's timestamps, in one line for manifests and contact sheets. */
export function configLine(
  id: StrategyId,
  c: {
    budget: number;
    uniform: { endpoints: string };
    random: { seed: string };
    rate: { fps: number; overCap: string };
    custom: { unit: string; source: string | null };
  },
): string {
  switch (id) {
    case 'uniform':
      return `Uniform, ${c.uniform.endpoints} endpoints, budget ${c.budget}`;
    case 'random':
      return `Seeded random, seed "${c.random.seed}", budget ${c.budget}`;
    case 'rate':
      return `Fixed rate ${c.rate.fps} fps, ${c.rate.overCap === 'spread' ? 'spread' : 'first frames'} over a cap of ${c.budget}`;
    case 'custom':
      return `Custom timestamps (${c.custom.source ?? 'pasted'}, ${c.custom.unit})`;
  }
}
