/**
 * Where the stage's controls go. Under the picture by default. When the picture leaves enough
 * empty stage on both sides (portrait footage, or a very wide window), the controls move into
 * those margins and the picture takes the full height. Decided from the stage's own size and
 * the picture's shape, never from the window.
 */

/** Padding around the picture inside the stage. */
export const STAGE_PAD = 12;
/** Width the transport or the held-frame column needs beside the picture. */
export const SIDE_RAIL = 300;
/** Height the held-frame column needs: the Source switch and two held frames. */
export const SIDE_COLUMN = 240;

export type ControlsPlacement = 'under' | 'beside';

export interface StageLayout {
  controls: ControlsPlacement;
  /** Empty stage on each side of the picture, in px, in the chosen layout. */
  margin: number;
}

/** Empty width on each side of a picture fitted into a box. */
const marginOf = (width: number, height: number, aspect: number) => {
  const w = Math.max(0, width - 2 * STAGE_PAD);
  const h = Math.max(0, height - 2 * STAGE_PAD);
  return (width - Math.min(w, h * aspect)) / 2;
};

/**
 * `height` is the stage's full height and `barHeight` what the controls take when they sit
 * under the picture.
 */
export function stageLayout(
  width: number,
  height: number,
  aspect: number,
  barHeight: number,
): StageLayout {
  if (!(width > 0 && height > 0 && aspect > 0)) return { controls: 'under', margin: 0 };
  const beside = marginOf(width, height, aspect);
  if (beside >= SIDE_RAIL && height >= SIDE_COLUMN) return { controls: 'beside', margin: beside };
  return { controls: 'under', margin: marginOf(width, height - barHeight, aspect) };
}

/** Largest box of this shape that fits the given width and height. */
export function fitBox(aspect: number, maxWidth: number, maxHeight: number) {
  const height = Math.min(maxHeight, maxWidth / aspect);
  return { width: Math.round(height * aspect), height: Math.round(height) };
}
