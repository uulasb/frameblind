/**
 * Deterministic PRNG utilities. Results depend only on the seed, never on
 * Math.random, the clock, or the host platform.
 */

/** mulberry32: small, fast 32-bit generator. Returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a 32-bit hash of a string (UTF-16 code units). */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Maps user seed input to an unsigned 32-bit integer.
 *
 * The input is trimmed. If what is left is only decimal digits and its value is in [0, 2^32),
 * that value is the seed: leading zeros do not change it, so `7`, `007` and `0000000000007` are
 * the same seed. Anything else (letters, signs, decimals, the empty string, or a number of 2^32
 * or more) is hashed as typed with FNV-1a.
 */
export function resolveSeed(input: string | number): number {
  const text = String(input).trim();
  if (/^\d+$/.test(text)) {
    const digits = text.replace(/^0+(?=\d)/, '');
    if (digits.length <= 10) {
      const n = Number(digits);
      if (n <= 0xffffffff) return n;
    }
  }
  return fnv1a(text);
}
