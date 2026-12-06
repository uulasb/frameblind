import { describe, expect, it } from 'vitest';
import {
  clampStageShare,
  DEFAULT_LAYOUT,
  foldAll,
  MAX_STAGE_SHARE,
  MIN_STAGE_SHARE,
  parseLayout,
  toggleFold,
} from './workspaceLayout';

describe('workspace layout', () => {
  it('keeps the footage share within its limits', () => {
    expect(clampStageShare(0)).toBe(MIN_STAGE_SHARE);
    expect(clampStageShare(1)).toBe(MAX_STAGE_SHARE);
    expect(clampStageShare(0.55)).toBe(0.55);
  });

  it('folds lanes one at a time and all together', () => {
    expect(toggleFold([], 'rate')).toEqual(['rate']);
    expect(toggleFold(['rate', 'uniform'], 'rate')).toEqual(['uniform']);
    expect(foldAll(['rate'], ['uniform', 'rate'])).toEqual(['uniform', 'rate']);
    expect(foldAll(['rate', 'uniform'], ['uniform', 'rate'])).toEqual([]);
  });

  it('defaults a missing or broken layout, field by field', () => {
    expect(parseLayout(undefined)).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout([])).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout({ folded: 'rate', findingsOpen: 'no', stageShare: 'big' })).toEqual(
      DEFAULT_LAYOUT,
    );
    expect(parseLayout({ findingsOpen: false })).toEqual({
      ...DEFAULT_LAYOUT,
      findingsOpen: false,
    });
  });

  it('keeps only known lanes, once each, and clamps the share', () => {
    expect(
      parseLayout({ folded: ['custom', 'nope', 'random', 'custom'], stageShare: 0.9 }),
    ).toEqual({ folded: ['random', 'custom'], findingsOpen: true, stageShare: MAX_STAGE_SHARE });
  });
});
