import type { PatchGeometry, Rect } from './patchGeometry';

/**
 * Selecting patches, and moving between the three places a patch lives:
 * the source frame (source pixels), the resized target (target pixels, where
 * the grid is cut) and the sequence (an index, row by row, left to right).
 *
 * Everything here is geometry for a generic square grid. An index is a patch
 * position, not a model's token.
 */
export interface Cell {
  row: number;
  col: number;
}

/** A block of the grid, or a stretch of the sequence. Bounds are inclusive. */
export type PatchSelection =
  | { kind: 'rect'; r0: number; c0: number; r1: number; c1: number }
  | { kind: 'range'; from: number; to: number };

/** The selected columns of one row. */
export interface Span {
  row: number;
  c0: number;
  c1: number;
}
export interface Block {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}
/** Consecutive positions in the sequence. */
export interface Run {
  start: number;
  length: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const indexOf = (cell: Cell, cols: number) => cell.row * cols + cell.col;
export const cellOf = (index: number, cols: number): Cell => ({
  row: Math.floor(index / cols),
  col: index % cols,
});

export const rectSelection = (a: Cell, b: Cell): PatchSelection => ({
  kind: 'rect',
  r0: Math.min(a.row, b.row),
  c0: Math.min(a.col, b.col),
  r1: Math.max(a.row, b.row),
  c1: Math.max(a.col, b.col),
});

export const rangeSelection = (a: number, b: number): PatchSelection => ({
  kind: 'range',
  from: Math.min(a, b),
  to: Math.max(a, b),
});

/** Fits a selection to a grid that may have changed size. Null when nothing of it is left. */
export function clampSelection(
  sel: PatchSelection | null,
  cols: number,
  rows: number,
): PatchSelection | null {
  if (!sel || cols < 1 || rows < 1) return null;
  if (sel.kind === 'range') {
    const last = cols * rows - 1;
    if (sel.from > last) return null;
    return { kind: 'range', from: Math.max(0, sel.from), to: Math.min(last, sel.to) };
  }
  if (sel.r0 > rows - 1 || sel.c0 > cols - 1) return null;
  return { ...sel, r1: Math.min(rows - 1, sel.r1), c1: Math.min(cols - 1, sel.c1) };
}

/** The selection as columns per row, top to bottom. */
export function spansOf(sel: PatchSelection | null, cols: number): Span[] {
  if (!sel || cols < 1) return [];
  const spans: Span[] = [];
  if (sel.kind === 'rect') {
    for (let row = sel.r0; row <= sel.r1; row++) spans.push({ row, c0: sel.c0, c1: sel.c1 });
    return spans;
  }
  const first = cellOf(sel.from, cols);
  const last = cellOf(sel.to, cols);
  for (let row = first.row; row <= last.row; row++) {
    spans.push({
      row,
      c0: row === first.row ? first.col : 0,
      c1: row === last.row ? last.col : cols - 1,
    });
  }
  return spans;
}

/** Rows that select the same columns, merged into rectangles for drawing. */
export function blocksOf(spans: readonly Span[]): Block[] {
  const blocks: Block[] = [];
  for (const s of spans) {
    const prev = blocks[blocks.length - 1];
    if (prev && prev.r1 === s.row - 1 && prev.c0 === s.c0 && prev.c1 === s.c1) prev.r1 = s.row;
    else blocks.push({ r0: s.row, r1: s.row, c0: s.c0, c1: s.c1 });
  }
  return blocks;
}

/** Where the selection lands in the sequence. A row that ends where the next begins is one run. */
export function runsOf(spans: readonly Span[], cols: number): Run[] {
  const runs: Run[] = [];
  for (const s of spans) {
    const start = s.row * cols + s.c0;
    const length = s.c1 - s.c0 + 1;
    const prev = runs[runs.length - 1];
    if (prev && prev.start + prev.length === start) prev.length += length;
    else runs.push({ start, length });
  }
  return runs;
}

export const countOf = (spans: readonly Span[]) => spans.reduce((n, s) => n + s.c1 - s.c0 + 1, 0);

/** A point of the source frame, in target pixels. */
export function sourceToTarget(g: PatchGeometry, x: number, y: number) {
  return {
    x: (x - g.sourceRect.x) * g.scaleX + g.destRect.x,
    y: (y - g.sourceRect.y) * g.scaleY + g.destRect.y,
  };
}

/** A point of the target, in source pixels. May fall outside the frame where the target is padded. */
export function targetToSource(g: PatchGeometry, x: number, y: number) {
  return {
    x: (x - g.destRect.x) / g.scaleX + g.sourceRect.x,
    y: (y - g.destRect.y) / g.scaleY + g.sourceRect.y,
  };
}

/**
 * The grid cell under a target-pixel point. A point outside the grid (the remainder a patch size
 * leaves over, or beyond the target) is in no patch: it gives null, or the nearest cell when
 * `nearest` is set, which is what a drag that has left the grid wants.
 */
export function cellAtTarget(
  g: PatchGeometry,
  patchSize: number,
  x: number,
  y: number,
  nearest = false,
): Cell | null {
  if (g.cols < 1 || g.rows < 1) return null;
  const inside = x >= 0 && y >= 0 && x < g.cols * patchSize && y < g.rows * patchSize;
  if (!inside && !nearest) return null;
  return {
    col: clamp(Math.floor(x / patchSize), 0, g.cols - 1),
    row: clamp(Math.floor(y / patchSize), 0, g.rows - 1),
  };
}

/** Whether a source-pixel point survives the resize. Pixels a crop discards reach no patch. */
export function sourceIsKept(g: PatchGeometry, x: number, y: number): boolean {
  const s = g.sourceRect;
  return x >= s.x && y >= s.y && x < s.x + s.width && y < s.y + s.height;
}

/**
 * The part of the source frame a block of patches was computed from, clipped
 * to pixels that exist. Null when the block holds only padding.
 */
export function blockSourceRect(g: PatchGeometry, patchSize: number, b: Block): Rect | null {
  const s = g.sourceRect;
  const a = targetToSource(g, b.c0 * patchSize, b.r0 * patchSize);
  const z = targetToSource(g, (b.c1 + 1) * patchSize, (b.r1 + 1) * patchSize);
  const x0 = Math.max(s.x, a.x);
  const y0 = Math.max(s.y, a.y);
  const x1 = Math.min(s.x + s.width, z.x);
  const y1 = Math.min(s.y + s.height, z.y);
  if (x1 - x0 <= 1e-6 || y1 - y0 <= 1e-6) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * How far a row has travelled from the grid to the sequence, 0 to 1, at
 * overall progress `u`. Rows leave in reading order, each starting as the one
 * before it is most of the way there, so no more than two are ever in flight.
 */
export function rowProgress(u: number, row: number, rows: number, flight = 1.6): number {
  if (rows < 1) return 0;
  const p = clamp((u * (rows - 1 + flight) - row) / flight, 0, 1);
  // Snap away floating-point dust so the last row lands exactly.
  return p > 1 - 1e-9 ? 1 : p < 1e-9 ? 0 : p;
}

/**
 * The outline of a selection as line segments in cell units, `[x0, y0, x1, y1]`.
 * Edges shared by two selected patches are left out, so a selection that
 * spans several rows reads as one shape.
 */
export function outlineOf(spans: readonly Span[]): [number, number, number, number][] {
  const segments: [number, number, number, number][] = [];
  const byRow = new Map(spans.map((s) => [s.row, s]));
  /** Parts of [a, b) not covered by a neighbouring row's span. */
  const uncovered = (a: number, b: number, other: Span | undefined): [number, number][] => {
    if (!other || other.c1 + 1 <= a || other.c0 >= b) return [[a, b]];
    const parts: [number, number][] = [];
    if (other.c0 > a) parts.push([a, other.c0]);
    if (other.c1 + 1 < b) parts.push([other.c1 + 1, b]);
    return parts;
  };
  for (const s of spans) {
    const left = s.c0;
    const right = s.c1 + 1;
    segments.push([left, s.row, left, s.row + 1], [right, s.row, right, s.row + 1]);
    for (const [a, b] of uncovered(left, right, byRow.get(s.row - 1))) {
      segments.push([a, s.row, b, s.row]);
    }
    for (const [a, b] of uncovered(left, right, byRow.get(s.row + 1))) {
      segments.push([a, s.row + 1, b, s.row + 1]);
    }
  }
  return segments;
}
