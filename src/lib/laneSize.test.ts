import { describe, expect, it } from 'vitest';
import { COLLAPSED_FILM, collapsedSaving, filmHeight, FRAME_INSET, frameWidth } from './laneSize';

describe('lane sizes', () => {
  it('gives taller windows a taller film', () => {
    const heights = [720, 768, 900, 1080, 1440].map((h) => filmHeight(h, 16 / 9));
    expect(heights).toEqual([36, 42, 54, 64, 76]);
  });

  it('does not change a landscape film with the picture shape', () => {
    expect(filmHeight(768, 2.4)).toBe(filmHeight(768, 16 / 9));
    expect(filmHeight(768, 1)).toBe(filmHeight(768, 16 / 9));
  });

  it('gives a portrait picture a slightly taller film, up to a limit', () => {
    expect(filmHeight(768, 9 / 16)).toBe(50);
    expect(filmHeight(768, 0.2)).toBe(50);
    // A whole 9:16 frame is at least 19 px wide at every window height.
    for (const h of [720, 768, 900]) {
      expect(frameWidth(filmHeight(h, 9 / 16), 9 / 16)).toBeGreaterThanOrEqual(19);
    }
  });

  it('a collapsed lane hands the rest of its film to the lane on show', () => {
    expect(collapsedSaving(768, 16 / 9)).toBe(42 - COLLAPSED_FILM);
  });

  it('sizes a whole frame from the film, and crops very wide pictures', () => {
    expect(frameWidth(42, 16 / 9)).toBe(Math.round((42 - 2 * FRAME_INSET) * (16 / 9)));
    expect(frameWidth(42, 4)).toBe(frameWidth(42, 2.4));
  });
});
