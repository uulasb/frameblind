import { STRATEGY_IDS, type StrategyId } from './sampling';

/** How a document's workspace is arranged. Saved with the project; never changes the data. */
export interface WorkspaceLayout {
  /** Lanes shown as tick strips instead of frames. */
  folded: StrategyId[];
  /** Whether Findings sit beside the footage, or fold to a strip. */
  findingsOpen: boolean;
  /** The footage's share of the height it shares with the timeline. */
  stageShare: number;
}

export const MIN_STAGE_SHARE = 0.3;
export const MAX_STAGE_SHARE = 0.72;
export const DEFAULT_LAYOUT: WorkspaceLayout = { folded: [], findingsOpen: true, stageShare: 0.5 };

export function clampStageShare(v: number): number {
  return Math.min(MAX_STAGE_SHARE, Math.max(MIN_STAGE_SHARE, v));
}

export function toggleFold(folded: readonly StrategyId[], lane: StrategyId): StrategyId[] {
  return folded.includes(lane) ? folded.filter((x) => x !== lane) : [...folded, lane];
}

/** Every lane folded, or every lane open: what the fold-all control does next. */
export function foldAll(folded: readonly StrategyId[], lanes: readonly StrategyId[]): StrategyId[] {
  return lanes.every((lane) => folded.includes(lane)) ? [] : [...lanes];
}

/**
 * Reads a saved layout. Anything missing or not valid falls back to the default, so a project
 * saved before layouts were kept opens as it always did.
 */
export function parseLayout(data: unknown): WorkspaceLayout {
  const o = typeof data === 'object' && data !== null && !Array.isArray(data) ? data : {};
  const v = o as Record<string, unknown>;
  const folded = Array.isArray(v.folded)
    ? STRATEGY_IDS.filter((id) => (v.folded as unknown[]).includes(id))
    : DEFAULT_LAYOUT.folded;
  const share =
    typeof v.stageShare === 'number' && Number.isFinite(v.stageShare)
      ? clampStageShare(v.stageShare)
      : DEFAULT_LAYOUT.stageShare;
  return {
    folded,
    findingsOpen:
      typeof v.findingsOpen === 'boolean' ? v.findingsOpen : DEFAULT_LAYOUT.findingsOpen,
    stageShare: share,
  };
}
