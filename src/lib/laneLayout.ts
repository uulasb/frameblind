/**
 * Places fixed-width thumbnails along a lane so that none overlap.
 *
 * Each thumbnail wants to be centred on its sample's exact x position. Where
 * samples sit closer together than a thumbnail is wide, the thumbnails are
 * pushed apart by the smallest total displacement, and the UI draws a leader
 * line from each one back to its exact tick. Only the picture moves: the tick,
 * and therefore the timestamp, never does.
 */
export interface LaneLayout {
  /** Left edge of each thumbnail, in the order the anchors were given. */
  lefts: number[];
  /** Thumbnail width actually used; shrinks so that every sample fits when it can. */
  width: number;
  /** True when even the narrowest thumbnails cannot fit side by side and they overlap evenly. */
  overlapping: boolean;
}

export interface LaneLayoutInput {
  /** Exact x of each sample, sorted ascending, in pixels from the lane's left edge. */
  anchors: readonly number[];
  laneWidth: number;
  maxWidth: number;
  minWidth: number;
  gap: number;
}

export function layoutLane({
  anchors,
  laneWidth,
  maxWidth,
  minWidth,
  gap,
}: LaneLayoutInput): LaneLayout {
  const n = anchors.length;
  if (n === 0 || !(laneWidth > 0)) return { lefts: [], width: maxWidth, overlapping: false };
  const fit = (laneWidth - (n - 1) * gap) / n;
  const width = Math.max(Math.min(minWidth, laneWidth), Math.min(maxWidth, Math.floor(fit)));
  const limit = Math.max(0, laneWidth - width);

  if (n > 1 && n * width + (n - 1) * gap > laneWidth) {
    // Not enough room even at the minimum width: spread them evenly in sample order.
    return { lefts: anchors.map((_, i) => (i * limit) / (n - 1)), width, overlapping: true };
  }

  // Merge neighbours into blocks. A block sits at the mean of where its members
  // want to be, which minimises squared displacement, clamped to the lane.
  const step = width + gap;
  interface Block {
    first: number;
    count: number;
    /** Sum over members of (desired left − offset inside the block). */
    sum: number;
    left: number;
  }
  const place = (b: Block) => {
    const span = b.count * step - gap;
    b.left = Math.min(Math.max(b.sum / b.count, 0), Math.max(0, laneWidth - span));
  };
  const blocks: Block[] = [];
  anchors.forEach((x, i) => {
    const block: Block = { first: i, count: 1, sum: x - width / 2, left: 0 };
    place(block);
    blocks.push(block);
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1]!;
      const a = blocks[blocks.length - 2]!;
      if (a.left + a.count * step <= b.left + 1e-9) break;
      a.sum += b.sum - b.count * a.count * step;
      a.count += b.count;
      place(a);
      blocks.pop();
    }
  });
  const lefts = new Array<number>(n);
  for (const b of blocks) {
    for (let k = 0; k < b.count; k++) lefts[b.first + k] = b.left + k * step;
  }
  return { lefts, width, overlapping: false };
}

export interface Exposure {
  /** Left edge of the window, in pixels from the lane's left edge. */
  left: number;
  width: number;
  /** True when the window is narrower than a whole frame, so it shows a strip of it. */
  cropped: boolean;
}

export interface ExposureInput {
  /** Exact x of each sample, sorted ascending, in pixels from the lane's left edge. */
  anchors: readonly number[];
  laneWidth: number;
  /** Width of a whole frame. */
  fullWidth: number;
  /** Narrowest window, so a crowded sample can still be seen and picked. */
  minWidth: number;
  /** Largest share of the distance to the nearest neighbour that a window may take. */
  share: number;
}

/**
 * Windows that expose each sampled frame on the film, centred on the sample's exact x.
 *
 * Nothing is pushed aside: a window never leaves its timestamp. Where samples crowd, their
 * windows narrow to strips instead, so the film between them, which is the unsampled time,
 * always stays in view and the lane shows how dense the sampling is.
 */
export function exposeLane({
  anchors,
  laneWidth,
  fullWidth,
  minWidth,
  share,
}: ExposureInput): Exposure[] {
  if (!(laneWidth > 0)) return [];
  return anchors.map((x, i) => {
    const before = i > 0 ? x - anchors[i - 1]! : Infinity;
    const after = i < anchors.length - 1 ? anchors[i + 1]! - x : Infinity;
    const room = Math.min(before, after) * share;
    const width = Math.max(Math.min(minWidth, fullWidth), Math.min(fullWidth, room));
    const left = Math.max(0, x - width / 2);
    const right = Math.min(laneWidth, x + width / 2);
    return { left, width: Math.max(0, right - left), cropped: width < fullWidth - 0.5 };
  });
}
