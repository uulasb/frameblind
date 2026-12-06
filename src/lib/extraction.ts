export type ExtractionStatus = 'pending' | 'ok' | 'failed';

export interface ExtractionProgress {
  total: number;
  ready: number;
  failed: number;
  pending: number;
  /** What to tell the user, or null when every frame is there and nothing needs saying. */
  label: string | null;
}

/**
 * Counts how far a set of frame extractions has come. The label states counts only: decoding
 * time per frame is not predictable, so there is no percentage and no estimate.
 */
export function extractionProgress(statuses: readonly ExtractionStatus[]): ExtractionProgress {
  const total = statuses.length;
  const ready = statuses.filter((s) => s === 'ok').length;
  const failed = statuses.filter((s) => s === 'failed').length;
  const pending = total - ready - failed;
  let label: string | null = null;
  if (pending > 0) {
    label = `Extracting frames · ${ready} of ${total}`;
    if (failed > 0) label += ` · ${failed} failed`;
  } else if (failed > 0) {
    label = `${failed} of ${total} ${total === 1 ? 'frame' : 'frames'} could not be extracted`;
  }
  return { total, ready, failed, pending, label };
}
