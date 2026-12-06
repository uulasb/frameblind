/** A frame at least this wide prints its own sample number inside it. */
export const NUMBER_INSIDE_MIN = 40;
/** Closest two printed numbers may sit on a dense lane, centre to centre, in pixels. */
export const NUMBER_SPACING = 44;
const STRIDES = [1, 2, 5, 10, 20, 50];

/**
 * Which samples on a dense lane carry a number below their frame. Every k-th sample is
 * numbered, with k the smallest of 1, 2, 5, 10… that keeps numbers `spacing` apart. The
 * emphasised samples (selected, hovered or focused) are always
 * numbered. Any regular number closer than `spacing` to one already printed, or to an
 * emphasised one, is dropped, so clustered random samples do not pile up.
 */
export function denseNumbers(
  centers: readonly number[],
  emphasized: readonly number[],
  spacing = NUMBER_SPACING,
): Set<number> {
  const n = centers.length;
  const out = new Set<number>();
  if (n === 0) return out;
  const pitch = n > 1 ? (centers[n - 1]! - centers[0]!) / (n - 1) : Infinity;
  const stride = STRIDES.find((k) => k * pitch >= spacing) ?? STRIDES[STRIDES.length - 1]!;
  const marked = emphasized.filter((i) => i >= 0 && i < n);
  let last = -Infinity;
  for (let i = 0; i < n; i++) {
    if ((i + 1) % stride !== 0) continue;
    if (centers[i]! - last < spacing) continue;
    if (marked.some((m) => m !== i && Math.abs(centers[m]! - centers[i]!) < spacing)) continue;
    out.add(i);
    last = centers[i]!;
  }
  for (const m of marked) out.add(m);
  return out;
}
