import { sha256 } from './sha256';

export const FINGERPRINT_BYTES = 1024 * 1024;
export const FINGERPRINT_METHOD =
  'SHA-256 of the file size as 8 little-endian bytes, then its first and last MiB (the whole file when smaller than 2 MiB)';

/** The bytes the fingerprint hashes, in order. Pure, so it can be tested without a file. */
export function fingerprintParts(size: number): { start: number; end: number }[] {
  if (size <= 2 * FINGERPRINT_BYTES) return [{ start: 0, end: size }];
  return [
    { start: 0, end: FINGERPRINT_BYTES },
    { start: size - FINGERPRINT_BYTES, end: size },
  ];
}

export async function fingerprint(file: Blob): Promise<string> {
  const head = new ArrayBuffer(8);
  new DataView(head).setBigUint64(0, BigInt(file.size), true);
  const parts = await Promise.all(
    fingerprintParts(file.size).map((p) => file.slice(p.start, p.end).arrayBuffer()),
  );
  const all = new Uint8Array(8 + parts.reduce((n, p) => n + p.byteLength, 0));
  all.set(new Uint8Array(head), 0);
  let at = 8;
  for (const p of parts) {
    all.set(new Uint8Array(p), at);
    at += p.byteLength;
  }
  const digest = globalThis.crypto?.subtle
    ? new Uint8Array(await crypto.subtle.digest('SHA-256', all))
    : sha256(all);
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}
