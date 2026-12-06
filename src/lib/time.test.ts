import { describe, expect, it } from 'vitest';
import { formatTime, isAtClipEnd } from './time';

describe('formatTime', () => {
  it('formats minutes, seconds and hours', () => {
    expect(formatTime(0)).toBe('0:00.000');
    expect(formatTime(7.3)).toBe('0:07.300');
    expect(formatTime(75.25, 2)).toBe('1:15.25');
    expect(formatTime(3725.5)).toBe('1:02:05.500');
    expect(formatTime(-1.5)).toBe('-0:01.500');
    expect(formatTime(NaN)).toBe('–');
  });

  it('carries into the next minute or hour instead of showing 60 seconds', () => {
    expect(formatTime(59.9996)).toBe('1:00.000');
    expect(formatTime(59.6, 0)).toBe('1:00');
    expect(formatTime(3599.9999)).toBe('1:00:00.000');
    expect(formatTime(59.9994)).toBe('0:59.999');
  });
});

describe('isAtClipEnd', () => {
  it('is true only at the rounded duration', () => {
    expect(isAtClipEnd(8.853333, 8.8533333)).toBe(true);
    expect(isAtClipEnd(8.85, 8.8533333)).toBe(false);
    expect(isAtClipEnd(0, 0)).toBe(false);
  });
});
