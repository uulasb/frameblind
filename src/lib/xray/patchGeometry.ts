/**
 * Patch geometry simulation.
 *
 * Pure arithmetic about how an image of a given size would be resized and cut
 * into a regular grid of square patches. This is geometry only: it is not the
 * visual token count of any particular model, and no model is consulted.
 */

/**
 * - `stretch`: scale width and height independently to the target (aspect ratio changes).
 * - `cover`: scale to fill the target, centre-crop the overflow.
 * - `contain`: scale to fit inside the target, pad the rest (letterbox).
 */
export type ResizeMode = 'stretch' | 'cover' | 'contain';

export interface GeometryInput {
  sourceWidth: number;
  sourceHeight: number;
  targetWidth: number;
  targetHeight: number;
  patchSize: number;
  resizeMode: ResizeMode;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PatchGeometry {
  valid: boolean;
  cols: number;
  rows: number;
  patchCount: number;
  /** Target pixels right of / below the last full patch (target size not divisible by patch size). */
  remainderX: number;
  remainderY: number;
  /** Region of the source image that ends up in the target. */
  sourceRect: Rect;
  /** Region of the target canvas the image is drawn into. */
  destRect: Rect;
  scaleX: number;
  scaleY: number;
  /** Fraction of source pixels discarded by cropping (cover mode). */
  croppedFraction: number;
  /** Fraction of target pixels that are padding (contain mode). */
  paddedFraction: number;
  /** Patches that contain no image content at all (contain mode). */
  emptyPatchCount: number;
}

const isPos = (n: number) => Number.isFinite(n) && n > 0;

/** Tolerance for floating-point noise in scaled rectangle edges, in pixels. */
const EPS = 1e-6;

export function computePatchGeometry(input: GeometryInput): PatchGeometry {
  const {
    sourceWidth: sw,
    sourceHeight: sh,
    targetWidth: tw,
    targetHeight: th,
    patchSize: p,
  } = input;
  if (![sw, sh, tw, th, p].every(isPos) || ![tw, th, p].every(Number.isInteger)) {
    const zero = { x: 0, y: 0, width: 0, height: 0 };
    return {
      valid: false,
      cols: 0,
      rows: 0,
      patchCount: 0,
      remainderX: 0,
      remainderY: 0,
      sourceRect: zero,
      destRect: zero,
      scaleX: 0,
      scaleY: 0,
      croppedFraction: 0,
      paddedFraction: 0,
      emptyPatchCount: 0,
    };
  }
  const cols = Math.floor(tw / p);
  const rows = Math.floor(th / p);
  let sourceRect: Rect = { x: 0, y: 0, width: sw, height: sh };
  let destRect: Rect = { x: 0, y: 0, width: tw, height: th };

  if (input.resizeMode === 'cover') {
    const scale = Math.max(tw / sw, th / sh);
    const width = tw / scale;
    const height = th / scale;
    sourceRect = { x: (sw - width) / 2, y: (sh - height) / 2, width, height };
  } else if (input.resizeMode === 'contain') {
    const scale = Math.min(tw / sw, th / sh);
    const width = sw * scale;
    const height = sh * scale;
    destRect = { x: (tw - width) / 2, y: (th - height) / 2, width, height };
  }

  let emptyPatchCount = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = c * p;
      const y0 = r * p;
      const overlaps =
        x0 < destRect.x + destRect.width - EPS &&
        x0 + p > destRect.x + EPS &&
        y0 < destRect.y + destRect.height - EPS &&
        y0 + p > destRect.y + EPS;
      if (!overlaps) emptyPatchCount++;
    }
  }

  return {
    valid: true,
    cols,
    rows,
    patchCount: cols * rows,
    remainderX: tw - cols * p,
    remainderY: th - rows * p,
    sourceRect,
    destRect,
    scaleX: destRect.width / sourceRect.width,
    scaleY: destRect.height / sourceRect.height,
    croppedFraction: 1 - (sourceRect.width * sourceRect.height) / (sw * sh),
    paddedFraction: 1 - (destRect.width * destRect.height) / (tw * th),
    emptyPatchCount,
  };
}

/**
 * Maps a patch (row, col) back to the region of the source image it was computed from,
 * clipped to the pixels that exist. Returns null for a patch made entirely of padding.
 */
export function patchSourceRect(
  g: PatchGeometry,
  patchSize: number,
  row: number,
  col: number,
): Rect | null {
  const s = g.sourceRect;
  const x0 = Math.max(s.x, (col * patchSize - g.destRect.x) / g.scaleX + s.x);
  const y0 = Math.max(s.y, (row * patchSize - g.destRect.y) / g.scaleY + s.y);
  const x1 = Math.min(s.x + s.width, ((col + 1) * patchSize - g.destRect.x) / g.scaleX + s.x);
  const y1 = Math.min(s.y + s.height, ((row + 1) * patchSize - g.destRect.y) / g.scaleY + s.y);
  if (x1 - x0 <= EPS || y1 - y0 <= EPS) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * The pixel value Pad to fit fills the unused part of the target with. It is image content in
 * the simulated resize (zero padding), not an interface colour, so it does not follow the theme.
 */
export const PADDING_PIXEL = '#000000';
