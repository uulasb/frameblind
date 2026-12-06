import { describe, expect, it } from 'vitest';
import { denseNumbers, NUMBER_SPACING } from './laneNumbers';

const even = (n: number, pitch: number) => Array.from({ length: n }, (_, i) => i * pitch + 3);
const numbers = (s: Set<number>) => [...s].sort((a, b) => a - b).map((i) => i + 1);

describe('denseNumbers', () => {
  it('numbers every sample when they are far enough apart', () => {
    expect(numbers(denseNumbers(even(6, 50), []))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('numbers every fifth sample on a 32-frame lane of slits', () => {
    // 32 slits 9 px apart: a stride of 5 is the first to keep numbers 44 px apart.
    expect(numbers(denseNumbers(even(32, 9), []))).toEqual([5, 10, 15, 20, 25, 30]);
  });

  it('keeps printed numbers at least the spacing apart', () => {
    for (const pitch of [3, 5, 7, 9, 12, 16, 22, 31]) {
      const c = even(32, pitch);
      const shown = [...denseNumbers(c, [])].sort((a, b) => a - b);
      for (let k = 2; k < shown.length; k++)
        expect(c[shown[k]!]! - c[shown[k - 1]!]!).toBeGreaterThanOrEqual(NUMBER_SPACING);
    }
  });

  it('always numbers the selected and focused samples and clears room around them', () => {
    const shown = numbers(denseNumbers(even(32, 9), [10, 21]));
    expect(shown).toContain(11);
    expect(shown).toContain(22);
    // 10, 15, 20 and 25 are within 44 px of 11 or 22; they give way.
    expect(shown).toEqual([5, 11, 22, 30]);
  });

  it('thins out clustered samples by where they actually are', () => {
    // Random samples bunch up: 0, 5, 10 px, then 100, 104 px.
    expect(numbers(denseNumbers([0, 5, 10, 100, 104], []))).toEqual([2, 4]);
  });

  it('ignores emphasis outside the lane and handles an empty lane', () => {
    expect(numbers(denseNumbers(even(3, 60), [-1, 7]))).toEqual([1, 2, 3]);
    expect(denseNumbers([], [0]).size).toBe(0);
  });
});
