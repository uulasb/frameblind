import { formatTime } from '../time';
import type { Sample } from '../sampling/overrides';
import type { StrategyId } from '../sampling';
import type { ProjectMedia } from '../project/format';
import type { PresentedTimeCheck } from '../video/frameRate';
import type { FrameCapture } from '../video/extractor';
import { zip } from '../project/zip';
import { buildManifest, contactLayout, frameFileName, type ExportedFrame } from './manifest';

/** What can decode a still: the document's sample decoder. */
export interface StillSource {
  captureStill(time: number, signal?: AbortSignal): Promise<FrameCapture>;
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A still at source resolution as a PNG blob, with what the browser reported for it. */
export async function stillAt(source: StillSource, time: number, signal?: AbortSignal) {
  const capture = await source.captureStill(time, signal);
  try {
    const blob = await (await fetch(capture.url)).blob();
    return { capture, blob };
  } finally {
    URL.revokeObjectURL(capture.url);
  }
}

export interface SequenceInput {
  source: StillSource;
  strategy: StrategyId;
  strategyLabel: string;
  config: string;
  media: ProjectMedia;
  presentedTime: PresentedTimeCheck;
  samples: readonly Sample[];
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

/** Decodes every sample of a lane at source resolution, in sample order. Failures are recorded. */
async function decodeAll(input: SequenceInput) {
  const out: { frame: ExportedFrame; blob: Blob | null }[] = [];
  let done = 0;
  input.onProgress?.(0, input.samples.length);
  for (const sample of input.samples) {
    if (input.signal?.aborted) throw new DOMException('Export was cancelled.', 'AbortError');
    const file = frameFileName(input.strategy, sample.index + 1, sample.time, input.samples.length);
    try {
      const { capture, blob } = await stillAt(input.source, sample.time, input.signal);
      out.push({
        frame: {
          sample,
          file,
          reportedSec: capture.reported,
          mediaTimeSec: capture.presented,
          width: capture.width,
          height: capture.height,
        },
        blob,
      });
    } catch (e) {
      if (input.signal?.aborted) throw e;
      out.push({
        frame: {
          sample,
          file: null,
          reportedSec: null,
          mediaTimeSec: null,
          width: null,
          height: null,
          error: e instanceof Error ? e.message : 'The frame could not be decoded.',
        },
        blob: null,
      });
    }
    input.onProgress?.(++done, input.samples.length);
  }
  return out;
}

const manifestOf = (input: SequenceInput, frames: ExportedFrame[]) =>
  buildManifest({
    strategy: input.strategy,
    strategyLabel: input.strategyLabel,
    config: input.config,
    media: input.media,
    presentedTime: input.presentedTime,
    frames,
  });

/** A ZIP of the lane's sampled frames as PNGs, with `manifest.json` first. */
export async function framesZip(input: SequenceInput): Promise<Blob> {
  const decoded = await decodeAll(input);
  const manifest = manifestOf(
    input,
    decoded.map((d) => d.frame),
  );
  const enc = new TextEncoder();
  const entries = [
    { name: 'manifest.json', data: enc.encode(JSON.stringify(manifest, null, 2) + '\n') },
  ];
  for (const d of decoded) {
    if (d.blob && d.frame.file)
      entries.push({ name: d.frame.file, data: new Uint8Array(await d.blob.arrayBuffer()) });
  }
  return new Blob([zip(entries).buffer as ArrayBuffer], { type: 'application/zip' });
}

const token = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/**
 * One PNG with every sampled frame of a lane, each captioned with its sample number and requested
 * timestamp, and a header naming the video, lane and settings. Returns the manifest alongside.
 */
export async function contactSheet(input: SequenceInput & { color: string }): Promise<Blob> {
  const decoded = await decodeAll(input);
  const first = decoded.find((d) => d.frame.width);
  const fw = first?.frame.width ?? input.media.width;
  const fh = first?.frame.height ?? input.media.height;
  const layout = contactLayout(decoded.length, fw, fh);
  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is unavailable.');
  const font = token('--font-sans', 'sans-serif');
  const fg = token('--color-fg', 'white');
  const muted = token('--color-muted', 'gray');
  const fault = token('--color-fault', 'red');
  ctx.fillStyle = token('--color-ground', 'black');
  ctx.fillRect(0, 0, layout.width, layout.height);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = fg;
  ctx.font = `600 22px ${font}`;
  ctx.fillText(
    `${input.media.fileName} · ${input.strategyLabel}, ${decoded.length} sampled frames`,
    16,
    34,
  );
  ctx.fillStyle = muted;
  ctx.font = `400 15px ${font}`;
  ctx.fillText(
    `${input.config} · requested timestamps · ${input.media.width}×${input.media.height} · Frameblind`,
    16,
    58,
  );
  for (let i = 0; i < decoded.length; i++) {
    const d = decoded[i]!;
    const cell = layout.cells[i]!;
    if (d.blob) {
      const bmp = await createImageBitmap(d.blob);
      ctx.drawImage(bmp, cell.x, cell.y, layout.cellWidth, layout.cellHeight);
      bmp.close();
    } else {
      ctx.strokeStyle = fault;
      ctx.strokeRect(cell.x + 0.5, cell.y + 0.5, layout.cellWidth - 1, layout.cellHeight - 1);
    }
    const y = cell.y + layout.cellHeight + 24;
    ctx.fillStyle = input.color;
    ctx.font = `600 16px ${font}`;
    const label = `#${d.frame.sample.index + 1}`;
    ctx.fillText(label, cell.x, y);
    const lw = ctx.measureText(label).width;
    ctx.fillStyle = d.blob ? fg : fault;
    ctx.font = `400 16px ${font}`;
    const moved = d.frame.sample.manual ? ' · moved by hand' : '';
    ctx.fillText(
      d.blob
        ? `${formatTime(d.frame.sample.time)}${moved}`
        : `${formatTime(d.frame.sample.time)} · not decoded`,
      cell.x + lw + 10,
      y,
    );
  }
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('The contact sheet could not be encoded.');
  return blob;
}
