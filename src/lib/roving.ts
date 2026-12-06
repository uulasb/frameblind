/**
 * Which item a key moves to in a group with one tab stop (a radio group): arrows step and wrap,
 * Home and End go to the ends. Returns null for keys the group does not handle.
 */
export function rovingIndex(key: string, current: number, count: number): number | null {
  if (count < 1 || current < 0 || current >= count) return null;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (current + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}
