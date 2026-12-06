import { laneIds, laneOf, type LaneSamples } from '../lib/sampling/lanes';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { coverageAcrossBudgets, describeSweep, losesCoverage } from '../lib/budgetCoverage';
import { eventCoverage, type EventInterval } from '../lib/coverage';
import { eventSummaries, findings } from '../lib/findings';
import { algorithmTimes, usesBudget, type StrategyId } from '../lib/sampling';
import type { Sample } from '../lib/sampling/overrides';
import { formatTime } from '../lib/time';
import { activeEventOf, type Action, type State } from '../state/store';
import { BudgetSweep, type SweepRow } from './BudgetSweep';
import { StrategyGlyph } from './icons';
import { STRATEGY_META } from './strategyMeta';

interface Props {
  state: State;
  dispatch: (action: Action) => void;
  samples: LaneSamples;
  duration: number;
  fileName: string;
  time: number;
  selected: { strategy: StrategyId; sample: Sample; count: number } | null;
  onReplace: (time: number) => void;
  onRestore: () => void;
  onInspect: () => void;
  /** Saves the selected sample at source resolution as a PNG. */
  /** Selects a strategy's sample nearest the event, only when asked. */
  onInspectNearest?: (strategy: StrategyId, sample: Sample) => void;
  /** The frame well, when the inspector sits beside the timeline. */
  well?: ReactNode;
  /** Opens the custom timestamp list for pasting or importing. */
}

function Section({
  title,
  aside,
  children,
  className = '',
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={`inspector-section flex flex-col gap-3 px-5 py-4 ${className}`}
    >
      <div className="flex min-h-7 items-center justify-between gap-3">
        <h2 id={id} className="text-ui font-semibold text-fg">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Inspector(props: Props) {
  const { state, dispatch, samples, duration, selected } = props;
  const event = activeEventOf(state);
  const found = event ? findings(samples, event, state) : null;
  const summaries = useMemo(
    () => (state.events.length > 1 ? eventSummaries(samples, state.events) : null),
    [samples, state.events],
  );
  // Timestamps only: each budget is sampled from the algorithm, nothing is decoded.
  const sweep = useMemo<SweepRow[] | null>(() => {
    if (!event) return null;
    const rows: SweepRow[] = [];
    for (const id of laneIds(samples)) {
      // A custom list is the same at every budget, so it has no row.
      if (!usesBudget(id)) continue;
      const cells = coverageAcrossBudgets(
        (budget) => algorithmTimes(id, { duration, budget }, state),
        event,
      );
      if (!cells) return null;
      rows.push({ id, cells, summary: describeSweep(cells), manual: state.overrides[id].length });
    }
    return rows;
  }, [event, samples, duration, state]);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    if (!found || !event) return;
    const text = [
      `Event "${event.label}" ${formatTime(event.start)}–${formatTime(event.end)} (${(event.end - event.start).toFixed(3)} s) in ${props.fileName}, ${state.budget} frames per clip:`,
      ...found.map((f) => `- ${f.headline}. ${f.detail}`),
      '',
      'Sampled timestamps compared with a hand-marked interval (Frameblind). Coverage is about timestamps, not about what a model perceived.',
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <aside
      aria-label="Findings and selected frame"
      className={`inspector console-side panel thin-scroll flex w-[300px] shrink-0 flex-col divide-y divide-white/[0.05] overflow-y-auto max-xl:w-[272px] max-lg:w-full max-lg:overflow-visible`}
    >
      {(props.well || selected) && (
        <section
          aria-label="Selected frame"
          className="inspector-section flex flex-col gap-3 px-5 py-4"
        >
          {props.well ??
            (selected && (
              <div className="flex items-center gap-2">
                <StrategyGlyph
                  id={selected.strategy}
                  color={STRATEGY_META[selected.strategy].color}
                  size={13}
                />
                <span className="text-ui font-medium text-fg">
                  {STRATEGY_META[selected.strategy].label}
                </span>
                <span className="num text-ui text-muted">
                  #{selected.sample.index + 1} of {selected.count}
                </span>
                <span className="num ml-auto text-ui text-fg">
                  {formatTime(selected.sample.time)}
                </span>
              </div>
            ))}
          {selected && (
            <>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  className="btn"
                  disabled={Math.abs(props.time - selected.sample.time) < 1e-6}
                  onClick={() => props.onReplace(props.time)}
                  data-testid="replace-sample"
                  title="Replace the selected sample's timestamp with the playhead position (R). You can also drag it along its lane."
                >
                  Move to playhead
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={props.onInspect}
                  data-testid="inspect-patches"
                >
                  Inspect patches
                </button>
              </div>
              {selected.sample.manual && (
                <button
                  type="button"
                  className="btn btn-quiet -mt-1 self-start"
                  onClick={props.onRestore}
                >
                  Restore its original timestamp
                </button>
              )}
            </>
          )}
        </section>
      )}

      {
        <Section
          title="Findings"
          aside={
            found && (
              <button
                type="button"
                className="text-cap font-medium text-fg/80 underline decoration-white/25 underline-offset-[3px] hover:text-fg hover:decoration-white/60"
                onClick={copy}
                data-testid="copy-finding"
              >
                {copied ? 'Copied' : 'Copy finding'}
              </button>
            )
          }
        >
          {summaries && (
            <ul
              className="flex flex-col gap-1"
              aria-label="Every event"
              data-testid="event-summaries"
            >
              {summaries.map((e) => {
                const on = e.id === event?.id;
                const missed = e.missedBy.map((id) => STRATEGY_META[id].label).join(', ');
                return (
                  <li key={e.id}>
                    <button
                      type="button"
                      aria-pressed={on}
                      data-testid="event-summary"
                      data-missed={e.missedBy.length > 0}
                      onClick={() => dispatch({ type: 'event-select', id: e.id })}
                      className={`flex w-full flex-col items-start gap-0.5 rounded-[8px] px-2.5 py-1.5 text-left transition-colors duration-150 ${
                        on
                          ? 'bg-white/[0.06] shadow-[inset_2px_0_0_var(--color-event)]'
                          : 'hover:bg-white/[0.04]'
                      }`}
                    >
                      <span className="flex w-full items-baseline gap-2">
                        <span
                          className={`truncate text-ui ${on ? 'font-semibold text-fg' : 'text-fg/80'}`}
                        >
                          {e.label}
                        </span>
                        <span className="num ml-auto shrink-0 text-cap text-faint">
                          {formatTime(e.start)}–{formatTime(e.end)}
                        </span>
                      </span>
                      {e.hasDuration && (
                        <span className="event-marks" aria-hidden>
                          {laneIds(samples).map((lane) => {
                            const miss = e.missedBy.includes(lane);
                            return (
                              <span key={lane} data-miss={miss} title={STRATEGY_META[lane].label}>
                                <StrategyGlyph
                                  id={lane}
                                  color={STRATEGY_META[lane].color}
                                  size={11}
                                  dim={e.empty.includes(lane)}
                                />
                                {!e.empty.includes(lane) && (
                                  <span
                                    className={
                                      miss
                                        ? 'h-0.5 w-2.5 rounded-full bg-event'
                                        : 'h-[7px] w-[7px] rotate-45 rounded-[1px] bg-event'
                                    }
                                  />
                                )}
                              </span>
                            );
                          })}
                        </span>
                      )}
                      <span className="text-cap text-muted">
                        {!e.hasDuration
                          ? 'No duration, so no coverage.'
                          : e.lanes === 0
                            ? 'No lane has timestamps.'
                            : e.missedBy.length === 0
                              ? e.empty.length > 0
                                ? 'Every lane with timestamps has a sample inside.'
                                : 'Every lane has a sample inside.'
                              : e.missedBy.length === e.lanes
                                ? 'No lane has a sample inside.'
                                : `No sample inside from ${missed}.`}
                        {e.hasDuration &&
                          e.empty.length > 0 &&
                          ` ${e.empty.map((id) => STRATEGY_META[id].label).join(', ')}: no timestamps.`}
                        {e.overlaps.length > 0 && ` Overlaps ${e.overlaps.join(', ')}.`}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {event && summaries && (
            <p className="text-cap text-muted" data-testid="findings-event">
              In <span className="font-semibold text-fg">{event.label}</span>:
            </p>
          )}
          {found && event ? (
            <>
              <ul className="flex flex-col gap-3" aria-live="polite" data-testid="findings">
                {found.map((f) => (
                  <li key={f.id} className="flex flex-col gap-1" data-missed={f.missed}>
                    <span className="flex items-center gap-2">
                      <StrategyGlyph id={f.id} color={STRATEGY_META[f.id].color} size={13} />
                      <span
                        className={`text-ui font-semibold ${f.missed ? 'text-event' : 'text-fg'}`}
                      >
                        {f.headline}
                      </span>
                      {/* Hit or miss is a shape as well as a colour: the lanes' diamond, or a bar. */}
                      <span
                        className={`ml-auto shrink-0 ${
                          f.missed
                            ? 'h-0.5 w-2.5 rounded-full bg-event'
                            : 'h-2 w-2 rotate-45 rounded-[1px] bg-event'
                        }`}
                        aria-hidden
                      />
                    </span>
                    <span className="num text-cap leading-relaxed text-muted">
                      <FindingDetail
                        strategy={f.id}
                        detail={f.detail}
                        samples={laneOf(samples, f.id)}
                        event={event}
                        selected={selected}
                        onInspect={props.onInspectNearest}
                      />
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : event ? (
            <p className="text-cap leading-relaxed text-muted" data-testid="findings-no-duration">
              {event.label} has no duration, so no timestamp can fall inside it. Set its end after
              its start.
            </p>
          ) : (
            <p className="text-cap leading-relaxed text-muted">
              Mark a short moment on the event lane, or press <kbd>I</kbd> and <kbd>O</kbd> at the
              playhead. Each strategy then gets one sentence: how many of its timestamps fall
              inside. Mark as many events as you need; they may overlap, and each is judged on its
              own.
            </p>
          )}
        </Section>
      }

      {sweep && (
        <Section title="Coverage across budgets" className="sweep-section">
          {summaries && event && (
            <p className="-mb-1 text-cap text-muted" data-testid="sweep-event">
              Coverage of <span className="font-semibold text-fg">{event.label}</span> at each
              budget
            </p>
          )}
          <BudgetSweep
            eventLabel={event?.label ?? 'event'}
            rows={sweep}
            budget={state.budget}
            onBudget={(budget) => dispatch({ type: 'budget', budget })}
          />
          {sweep.some((r) => losesCoverage(r.cells)) && (
            <p className="text-cap leading-relaxed text-muted" data-testid="sweep-note">
              Each budget places its own timestamps, so more frames can miss what fewer caught. Not
              a measure of model performance.
            </p>
          )}
        </Section>
      )}
    </aside>
  );
}

/**
 * A finding's text, with the sample it names (the first inside the event, or else the nearest)
 * as a link that selects it. Only a click selects it: marking an event never does.
 */
function FindingDetail(props: {
  strategy: StrategyId;
  detail: string;
  samples: readonly Sample[];
  event: EventInterval;
  selected: { strategy: StrategyId; sample: Sample } | null;
  onInspect?: (strategy: StrategyId, sample: Sample) => void;
}) {
  const cov = eventCoverage(
    props.samples.map((x) => x.time),
    props.event,
  );
  const at = cov?.insideIndices[0] ?? cov?.nearestIndex ?? null;
  const target = at === null ? undefined : props.samples[at];
  const ref = target && `#${target.index + 1}`;
  const split = ref ? props.detail.search(new RegExp(`${ref}(?!\\d)`)) : -1;
  if (!props.onInspect || !target || split < 0) return <>{props.detail}</>;
  const meta = STRATEGY_META[props.strategy];
  const label = meta.label;
  const inside = !!cov?.insideIndices.length;
  const which = inside ? 'the first sample inside the event' : 'the sample nearest the event';
  const on =
    props.selected?.strategy === props.strategy &&
    props.selected.sample.baseIndex === target.baseIndex;
  return (
    <>
      {props.detail.slice(0, split)}
      <button
        type="button"
        className={`num -mx-0.5 rounded-[4px] px-0.5 font-semibold underline decoration-2 underline-offset-[3px] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fg ${
          on ? 'bg-white/[0.1] text-fg' : 'text-fg hover:bg-white/[0.08] hover:decoration-fg'
        }`}
        style={{ textDecorationColor: on ? undefined : meta.color }}
        onClick={() => props.onInspect!(props.strategy, target)}
        aria-pressed={on}
        aria-label={`Select ${label} #${target.index + 1}, ${which}`}
        title={
          on
            ? `${label} #${target.index + 1} is selected`
            : `Select ${label} #${target.index + 1}, ${which}`
        }
        data-testid={`inspect-nearest-${props.strategy}`}
      >
        {ref}
      </button>
      {props.detail.slice(split + ref!.length)}
    </>
  );
}
