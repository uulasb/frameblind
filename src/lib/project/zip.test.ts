import { describe, expect, it } from 'vitest';
import { crc32, unzipStored, zip } from './zip';

describe('zip', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
  it('writes stored entries that read back in order', () => {
    const a = new TextEncoder().encode('{"frames":[]}');
    const b = new Uint8Array([137, 80, 78, 71, 0, 1, 2]);
    const out = zip([
      { name: 'manifest.json', data: a },
      { name: 'frames/001.png', data: b },
    ]);
    const back = unzipStored(out);
    expect(back.map((e) => e.name)).toEqual(['manifest.json', 'frames/001.png']);
    expect([...back[1]!.data]).toEqual([...b]);
    // End of central directory: two entries.
    const view = new DataView(out.buffer);
    expect(view.getUint32(out.length - 22, true)).toBe(0x06054b50);
    expect(view.getUint16(out.length - 22 + 10, true)).toBe(2);
  });
});
