import { describe, expect, it } from 'vitest';
import { extractionProgress } from './extraction';

describe('extractionProgress', () => {
  it('counts frames that are ready while others are pending', () => {
    const p = extractionProgress([
      'ok',
      'ok',
      'ok',
      'pending',
      'pending',
      'pending',
      'pending',
      'pending',
    ]);
    expect(p).toMatchObject({ total: 8, ready: 3, failed: 0, pending: 5 });
    expect(p.label).toBe('Extracting frames · 3 of 8');
  });

  it('says nothing once every frame is ready, or when there are none', () => {
    expect(extractionProgress(['ok', 'ok']).label).toBeNull();
    expect(extractionProgress([]).label).toBeNull();
  });

  it('keeps failures apart from frames that are ready', () => {
    expect(extractionProgress(['ok', 'failed', 'pending']).label).toBe(
      'Extracting frames · 1 of 3 · 1 failed',
    );
    expect(extractionProgress(['ok', 'failed', 'ok']).label).toBe(
      '1 of 3 frames could not be extracted',
    );
    expect(extractionProgress(['failed']).label).toBe('1 of 1 frame could not be extracted');
  });

  it('never states a percentage', () => {
    expect(extractionProgress(['ok', 'pending']).label).not.toMatch(/%/);
  });
});
