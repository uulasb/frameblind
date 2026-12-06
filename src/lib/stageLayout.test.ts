import { describe, expect, it } from 'vitest';
import { fitBox, SIDE_RAIL, stageLayout } from './stageLayout';

describe('stage layout', () => {
  it('keeps the controls under a picture that fills the width', () => {
    expect(stageLayout(1035, 400, 16 / 9, 56).controls).toBe('under');
    expect(stageLayout(1035, 400, 2.4, 56).controls).toBe('under');
  });

  it('moves the controls beside a portrait picture, which then takes the full height', () => {
    const layout = stageLayout(1035, 400, 9 / 16, 56);
    expect(layout.controls).toBe('beside');
    expect(layout.margin).toBeGreaterThanOrEqual(SIDE_RAIL);
  });

  it('keeps them under when the margins are too narrow for them', () => {
    expect(stageLayout(370, 500, 9 / 16, 56).controls).toBe('under');
  });

  it('decides the same way whichever layout it was measured in', () => {
    // Under the picture the stage is one bar taller on narrow screens; the answer must not flip.
    for (const [w, h, a] of [
      [880, 500, 9 / 16],
      [880, 500, 16 / 9],
      [700, 500, 1],
      [1100, 420, 4 / 3],
    ] as const) {
      const first = stageLayout(w, h, a, 56).controls;
      const again = stageLayout(w, first === 'beside' ? h : h + 56, a, 56).controls;
      const back = stageLayout(w, again === 'beside' ? h : h + 56, a, 56).controls;
      expect(back).toBe(again);
    }
  });

  it('reports the empty margin beside the picture', () => {
    // 1000 wide, 324 high under a 56 px bar: a 16:9 picture is 300 × 9/16... fitted by height.
    const { margin } = stageLayout(1000, 380, 16 / 9, 56);
    expect(margin).toBeCloseTo((1000 - 300 * (16 / 9)) / 2, 5);
  });

  it('has nothing to lay out before it is measured', () => {
    expect(stageLayout(0, 0, 16 / 9, 56)).toEqual({ controls: 'under', margin: 0 });
  });

  it('fits a box of a given shape', () => {
    expect(fitBox(16 / 9, 320, 400)).toEqual({ width: 320, height: 180 });
    expect(fitBox(9 / 16, 320, 240)).toEqual({ width: 135, height: 240 });
  });

  it('keeps the controls under the picture when the stage is too short for the column', () => {
    expect(stageLayout(900, 239, 9 / 16, 56).controls).toBe('under');
    expect(stageLayout(900, 240, 9 / 16, 56).controls).toBe('beside');
  });
});
