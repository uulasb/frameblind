import { eventCoverage, hasDuration, type EventInterval } from './coverage';
import { byStart, overlapsOf, type MarkedEvent } from './events';
import { describeConfig, strategies, type SamplingConfigs, type StrategyId } from './sampling';
import { laneIds, type LaneSamples } from './sampling/lanes';
import type { Sample } from './sampling/overrides';
import { formatTime } from './time';

export interface Finding {
  id: StrategyId;
  missed: boolean;
  headline: string;
  detail: string;
}

export type FindingSetup = SamplingConfigs;

const BY_HAND = 'moved by hand';
const at = (s: Sample) =>
  `#${s.index + 1} at ${formatTime(s.time)}${s.manual ? ` (${BY_HAND})` : ''}`;

/**
 * One plain sentence per strategy about the marked event, ready to paste elsewhere.
 *
 * It is written from the timestamps in effect, so a sample moved by hand counts where it now is,
 * and is named as moved: the sentence must not credit the algorithm with a position it did not
 * produce.
 */
export function findings(
  samples: LaneSamples,
  event: EventInterval,
  setup: FindingSetup,
): Finding[] | null {
  // An event with no duration contains no timestamp, so there is nothing to state about it.
  if (!hasDuration(event)) return null;
  // A lane with no timestamps yet (an empty custom list) has nothing to say about the event.
  return laneIds(samples).flatMap((id) => {
    const list = samples[id]!;
    if (list.length === 0) return [];
    const cov = eventCoverage(
      list.map((s) => s.time),
      event,
    )!;
    const nearest = cov.nearestIndex !== null ? list[cov.nearestIndex]! : null;
    const moved = list.filter((s) => s.manual).length;
    const how = describeConfig(id, setup) + (moved ? `, ${moved} ${BY_HAND}` : '');
    const label = strategies[id].label;
    if (!cov.hasTimestampInside) {
      return {
        id,
        missed: true,
        headline: `${label}: no sample inside`,
        detail: `None of ${list.length} timestamps (${how}) falls inside.${
          !nearest
            ? ''
            : cov.nearestAtEnd
              ? ` Nearest is ${at(nearest)}, on the event's end, which is excluded.`
              : ` Nearest is ${at(nearest)}, ${cov.nearestDistance!.toFixed(3)} s away.`
        }`,
      };
    }
    const hits = cov.insideIndices.map((i) => list[i]!);
    return {
      id,
      missed: false,
      headline: `${label}: ${cov.insideCount} ${cov.insideCount === 1 ? 'sample' : 'samples'} inside`,
      detail: `${hits.map(at).join(', ')} of ${list.length} timestamps (${how}).`,
    };
  });
}

export interface EventSummary {
  id: string;
  label: string;
  start: number;
  end: number;
  /** False for an event with no duration, which no timestamp can fall inside. */
  hasDuration: boolean;
  /** Lanes with timestamps, none of which falls inside the event. */
  missedBy: StrategyId[];
  /** Lanes with at least one timestamp. */
  lanes: number;
  /** Lanes on show with no timestamps at all, which cannot sample any event. */
  empty: StrategyId[];
  /** Names of the other events that share time with this one. */
  overlaps: string[];
}

/**
 * One line per event, in time order: which lanes have no timestamp inside it. Each event is
 * judged on its own, so a timestamp inside two overlapping events counts for both.
 */
export function eventSummaries(
  samples: LaneSamples,
  events: readonly MarkedEvent[],
): EventSummary[] {
  const ids = laneIds(samples).filter((id) => samples[id]!.length > 0);
  const empty = laneIds(samples).filter((id) => samples[id]!.length === 0);
  return byStart(events).map((e) => {
    const times = (id: StrategyId) => samples[id]!.map((s) => s.time);
    const missedBy = hasDuration(e)
      ? ids.filter((id) => !eventCoverage(times(id), e)!.hasTimestampInside)
      : [];
    return {
      id: e.id,
      label: e.label,
      start: e.start,
      end: e.end,
      hasDuration: hasDuration(e),
      missedBy,
      lanes: ids.length,
      empty,
      overlaps: overlapsOf(events, e).map((o) => o.label),
    };
  });
}
