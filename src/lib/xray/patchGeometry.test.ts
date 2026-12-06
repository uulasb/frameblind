import { describe, expect, it } from 'vitest';
import { computePatchGeometry, patchSourceRect, type GeometryInput } from './patchGeometry';

const base: GeometryInput = {
  sourceWidth: 1920,
  sourceHeight: 1080,
  targetWidth: 224,
  targetHeight: 224,
  patchSize: 16,
  resizeMode: 'stretch',
};

describe('computePatchGeometry', () => {
  it('224×224 with 16 px patches is a 14×14 grid of 196 patches', () => {
    const g = computePatchGeometry(base);
    expect(g).toMatchObject({ cols: 14, rows: 14, patchCount: 196, remainderX: 0, remainderY: 0 });
  });

  it('336×336 with 14 px patches is 24×24 = 576', () => {
    const g = computePatchGeometry({ ...base, targetWidth: 336, targetHeight: 336, patchSize: 14 });
    expect(g).toMatchObject({ cols: 24, rows: 24, patchCount: 576 });
  });

  it('reports remainder pixels when the target is not divisible', () => {
    const g = computePatchGeometry({ ...base, targetWidth: 230, targetHeight: 100, patchSize: 16 });
    expect(g).toMatchObject({ cols: 14, rows: 6, patchCount: 84, remainderX: 6, remainderY: 4 });
  });

  it('stretch uses the whole source and changes the aspect ratio', () => {
    const g = computePatchGeometry(base);
    expect(g.sourceRect).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    expect(g.scaleX).toBeCloseTo(224 / 1920);
    expect(g.scaleY).toBeCloseTo(224 / 1080);
    expect(g.croppedFraction).toBe(0);
    expect(g.paddedFraction).toBe(0);
  });

  it('cover centre-crops the source', () => {
    const g = computePatchGeometry({ ...base, resizeMode: 'cover' });
    expect(g.sourceRect).toEqual({ x: 420, y: 0, width: 1080, height: 1080 });
    expect(g.croppedFraction).toBeCloseTo(1 - 1080 / 1920);
    expect(g.scaleX).toBeCloseTo(g.scaleY);
  });

  it('contain letterboxes and counts empty patches', () => {
    const g = computePatchGeometry({ ...base, resizeMode: 'contain' });
    expect(g.destRect.width).toBe(224);
    expect(g.destRect.height).toBeCloseTo(126);
    expect(g.destRect.y).toBeCloseTo(49);
    expect(g.paddedFraction).toBeCloseTo(1 - 126 / 224);
    // Image occupies y in [49, 175): rows 3..10 overlap, rows 0-2 and 11-13 are empty.
    expect(g.emptyPatchCount).toBe(6 * 14);
  });

  it('is invalid for non-positive or fractional sizes', () => {
    expect(computePatchGeometry({ ...base, patchSize: 0 }).valid).toBe(false);
    expect(computePatchGeometry({ ...base, targetWidth: 224.5 }).valid).toBe(false);
    expect(computePatchGeometry({ ...base, sourceWidth: NaN }).valid).toBe(false);
  });

  it('yields zero patches when the patch is larger than the target', () => {
    const g = computePatchGeometry({ ...base, patchSize: 512 });
    expect(g).toMatchObject({ valid: true, patchCount: 0, remainderX: 224 });
  });
});

describe('patchSourceRect', () => {
  it('maps a patch back to source pixels', () => {
    const g = computePatchGeometry({ ...base, resizeMode: 'cover' });
    const r = patchSourceRect(g, 16, 0, 0)!;
    expect(r.x).toBeCloseTo(420);
    expect(r.y).toBeCloseTo(0);
    expect(r.width).toBeCloseTo((16 * 1080) / 224);
  });

  it('counts boundary-aligned padding patches and maps them to no source pixels', () => {
    const g = computePatchGeometry({
      sourceWidth: 800,
      sourceHeight: 600,
      targetWidth: 224,
      targetHeight: 224,
      patchSize: 14,
      resizeMode: 'contain',
    });
    expect(g.emptyPatchCount).toBe(64);
    expect(patchSourceRect(g, 14, 0, 0)).toBeNull();
    expect(patchSourceRect(g, 14, 1, 0)).toBeNull();
    const first = patchSourceRect(g, 14, 2, 0)!;
    expect(first.x).toBeCloseTo(0);
    expect(first.y).toBeCloseTo(0);
    expect(first.width).toBeCloseTo(50);
  });
});
