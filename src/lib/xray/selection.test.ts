import { describe, expect, it } from 'vitest';
import { computePatchGeometry, patchSourceRect } from './patchGeometry';
import {
  blockSourceRect,
  blocksOf,
  cellAtTarget,
  cellOf,
  clampSelection,
  countOf,
  indexOf,
  outlineOf,
  rangeSelection,
  rectSelection,
  rowProgress,
  runsOf,
  sourceIsKept,
  sourceToTarget,
  spansOf,
  targetToSource,
} from './selection';

const geometry = (resizeMode: 'stretch' | 'cover' | 'contain', size = 224, patchSize = 16) =>
  computePatchGeometry({
    sourceWidth: 640,
    sourceHeight: 360,
    targetWidth: size,
    targetHeight: size,
    patchSize,
    resizeMode,
  });

describe('patch selection', () => {
  it('converts between cells and sequence positions', () => {
    expect(indexOf({ row: 4, col: 5 }, 14)).toBe(61);
    expect(cellOf(61, 14)).toEqual({ row: 4, col: 5 });
    for (let i = 0; i < 196; i++) expect(indexOf(cellOf(i, 14), 14)).toBe(i);
  });

  it('turns a block of the image into separate runs of the sequence', () => {
    const sel = rectSelection({ row: 7, col: 8 }, { row: 4, col: 3 });
    const spans = spansOf(sel, 14);
    expect(countOf(spans)).toBe(24);
    expect(blocksOf(spans)).toEqual([{ r0: 4, r1: 7, c0: 3, c1: 8 }]);
    expect(runsOf(spans, 14)).toEqual([
      { start: 59, length: 6 },
      { start: 73, length: 6 },
      { start: 87, length: 6 },
      { start: 101, length: 6 },
    ]);
  });

  it('joins full-width rows into one run', () => {
    const spans = spansOf(rectSelection({ row: 2, col: 0 }, { row: 4, col: 13 }), 14);
    expect(runsOf(spans, 14)).toEqual([{ start: 28, length: 42 }]);
  });

  it('turns a stretch of the sequence into at most three blocks of the image', () => {
    const spans = spansOf(rangeSelection(106, 59), 14);
    expect(countOf(spans)).toBe(48);
    expect(runsOf(spans, 14)).toEqual([{ start: 59, length: 48 }]);
    expect(blocksOf(spans)).toEqual([
      { r0: 4, r1: 4, c0: 3, c1: 13 },
      { r0: 5, r1: 6, c0: 0, c1: 13 },
      { r0: 7, r1: 7, c0: 0, c1: 8 },
    ]);
    // Within one row it is a single block.
    expect(blocksOf(spansOf(rangeSelection(30, 33), 14))).toEqual([{ r0: 2, r1: 2, c0: 2, c1: 5 }]);
  });

  it('fits a selection to a grid that changed', () => {
    const rect = rectSelection({ row: 4, col: 3 }, { row: 20, col: 20 });
    expect(clampSelection(rect, 14, 14)).toEqual({ kind: 'rect', r0: 4, c0: 3, r1: 13, c1: 13 });
    expect(clampSelection(rect, 3, 3)).toBeNull();
    expect(clampSelection(rangeSelection(100, 400), 14, 14)).toEqual({
      kind: 'range',
      from: 100,
      to: 195,
    });
    expect(clampSelection(rangeSelection(200, 400), 14, 14)).toBeNull();
    expect(clampSelection(null, 14, 14)).toBeNull();
  });
});

describe('outlineOf', () => {
  const length = (segments: [number, number, number, number][]) =>
    segments.reduce((n, [x0, y0, x1, y1]) => n + Math.abs(x1 - x0) + Math.abs(y1 - y0), 0);

  it('outlines a block with its perimeter only', () => {
    const spans = spansOf(rectSelection({ row: 4, col: 3 }, { row: 7, col: 8 }), 14);
    expect(length(outlineOf(spans))).toBe(2 * (6 + 4));
  });

  it('outlines a multi-row stretch of the sequence as one shape', () => {
    // Positions 59 to 106 on a 14-column grid: a staircase, not three boxes.
    const spans = spansOf(rangeSelection(59, 106), 14);
    // Perimeter of the staircase: 2 x (14 wide + 4 tall).
    expect(length(outlineOf(spans))).toBe(2 * (14 + 4));
  });
});

describe('coordinate mapping', () => {
  it('round-trips between source and target in every resize mode', () => {
    for (const mode of ['stretch', 'cover', 'contain'] as const) {
      const g = geometry(mode);
      for (const [x, y] of [
        [0, 0],
        [320, 180],
        [639, 359],
        [137.5, 103.25],
      ] as const) {
        const t = sourceToTarget(g, x, y);
        const back = targetToSource(g, t.x, t.y);
        expect(back.x).toBeCloseTo(x, 9);
        expect(back.y).toBeCloseTo(y, 9);
      }
    }
  });

  it('maps the frame onto the target as each mode describes', () => {
    const near = (p: { x: number; y: number }, x: number, y: number) => {
      expect(p.x).toBeCloseTo(x, 9);
      expect(p.y).toBeCloseTo(y, 9);
    };
    // Stretch: corners to corners.
    near(sourceToTarget(geometry('stretch'), 640, 360), 224, 224);
    // Crop to fill: the centre stays the centre, and the left edge falls outside the target.
    const cover = geometry('cover');
    near(sourceToTarget(cover, 320, 180), 112, 112);
    expect(sourceToTarget(cover, 0, 0).x).toBeLessThan(0);
    near(targetToSource(cover, 0, 0), 140, 0);
    // Pad to fit: the frame sits in a band, with padding above and below.
    const contain = geometry('contain');
    near(sourceToTarget(contain, 0, 0), 0, 49);
    near(sourceToTarget(contain, 640, 360), 224, 175);
  });

  it('finds the cell under a point, and no cell for a point outside the grid', () => {
    const g = geometry('stretch');
    expect(cellAtTarget(g, 16, 80, 64)).toEqual({ row: 4, col: 5 });
    expect(cellAtTarget(g, 16, 95.9, 79.9)).toEqual({ row: 4, col: 5 });
    expect(cellAtTarget(g, 16, -40, 900)).toBeNull();
    expect(cellAtTarget(g, 16, 224, 10)).toBeNull();
    // A drag that leaves the grid keeps the nearest cell.
    expect(cellAtTarget(g, 16, -40, 900, true)).toEqual({ row: 13, col: 0 });
    // 230 / 16 leaves 6 px that belong to no patch.
    const odd = geometry('stretch', 230, 16);
    expect(odd.cols).toBe(14);
    expect(cellAtTarget(odd, 16, 223.9, 223.9)).toEqual({ row: 13, col: 13 });
    expect(cellAtTarget(odd, 16, 229, 229)).toBeNull();
    expect(cellAtTarget(odd, 16, 229, 229, true)).toEqual({ row: 13, col: 13 });
  });

  it('has no cell at all when the patch is larger than the target', () => {
    const none = geometry('stretch', 224, 300);
    expect(none.patchCount).toBe(0);
    expect(cellAtTarget(none, 300, 10, 10)).toBeNull();
    expect(cellAtTarget(none, 300, 10, 10, true)).toBeNull();
    expect(clampSelection(rectSelection({ row: 4, col: 3 }, { row: 7, col: 8 }), 0, 0)).toBeNull();
  });

  it('keeps only the source pixels the resize uses', () => {
    // 640 x 360 cropped to a square keeps x 140..500.
    const cover = geometry('cover');
    expect(sourceIsKept(cover, 32, 180)).toBe(false);
    expect(sourceIsKept(cover, 139.9, 180)).toBe(false);
    expect(sourceIsKept(cover, 140, 180)).toBe(true);
    expect(sourceIsKept(cover, 499.9, 180)).toBe(true);
    expect(sourceIsKept(cover, 500, 180)).toBe(false);
    for (const mode of ['stretch', 'contain'] as const) {
      expect(sourceIsKept(geometry(mode), 0, 0)).toBe(true);
      expect(sourceIsKept(geometry(mode), 639.9, 359.9)).toBe(true);
    }
  });

  it('agrees with the single-patch source rectangle', () => {
    for (const mode of ['stretch', 'cover', 'contain'] as const) {
      const g = geometry(mode);
      for (const [row, col] of [
        [0, 0],
        [4, 5],
        [13, 13],
        [3, 7],
      ] as const) {
        expect(blockSourceRect(g, 16, { r0: row, r1: row, c0: col, c1: col })).toEqual(
          patchSourceRect(g, 16, row, col),
        );
      }
    }
  });

  it('gives the source region of a block, clipped to pixels that exist', () => {
    const stretch = blockSourceRect(geometry('stretch'), 16, { r0: 4, r1: 7, c0: 3, c1: 8 })!;
    expect(stretch.x).toBeCloseTo((48 / 224) * 640, 9);
    expect(stretch.width).toBeCloseTo((96 / 224) * 640, 9);
    expect(stretch.y).toBeCloseTo((64 / 224) * 360, 9);
    expect(stretch.height).toBeCloseTo((64 / 224) * 360, 9);

    const contain = geometry('contain');
    // The top rows are padding only.
    expect(blockSourceRect(contain, 16, { r0: 0, r1: 2, c0: 0, c1: 13 })).toBeNull();
    // A block that straddles the band is clipped to the frame's top edge.
    const part = blockSourceRect(contain, 16, { r0: 2, r1: 3, c0: 0, c1: 0 })!;
    expect(part.y).toBe(0);
    expect(part.height).toBeCloseTo((64 - 49) / contain.scaleY, 9);
  });
});

describe('rowProgress', () => {
  it('starts with every row in the grid and ends with every row in the sequence', () => {
    for (let r = 0; r < 14; r++) {
      expect(rowProgress(0, r, 14)).toBe(0);
      expect(rowProgress(1, r, 14)).toBe(1);
    }
  });

  it('sends rows in reading order with at most two in flight', () => {
    for (let u = 0; u <= 1; u += 0.01) {
      const p = Array.from({ length: 56 }, (_, r) => rowProgress(u, r, 56));
      for (let r = 1; r < p.length; r++) expect(p[r]!).toBeLessThanOrEqual(p[r - 1]!);
      expect(p.filter((v) => v > 0 && v < 1).length).toBeLessThanOrEqual(2);
    }
  });
});
