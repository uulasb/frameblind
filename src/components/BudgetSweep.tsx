import type { BudgetCell } from '../lib/budgetCoverage';
import type { StrategyId } from '../lib/sampling';
import { StrategyGlyph } from './icons';
import { STRATEGY_META } from './strategyMeta';
import { onRadioGroupKey, radioTabIndex } from './ui';

export interface SweepRow {
  id: StrategyId;
  cells: BudgetCell[];
  summary: string;
  /** Samples moved by hand in this lane; the sweep leaves them out. */
  manual: number;
}

const TICKS = [2, 8, 16, 32];

/** The fixed markers, plus the chosen budget where it has room between them. */
function ticks(budget: number): number[] {
  if (TICKS.includes(budget) || TICKS.some((t) => Math.abs(t - budget) < 3)) return TICKS;
  return [...TICKS, budget].sort((a, b) => a - b);
}

/**
 * Event coverage at every frame budget, one row per strategy. A cell is tall where at least
 * one timestamp falls inside the event and a short bar where none does, so the state is a
 * shape as well as a colour. Choosing a cell sets the frame budget.
 */
export function BudgetSweep(props: {
  /** The name of the event the sweep is for. */
  eventLabel: string;
  rows: SweepRow[];
  budget: number;
  onBudget: (budget: number) => void;
}) {
  const { rows, budget } = props;
  const span = rows[0]?.cells.length ?? 0;
  const first = rows[0]?.cells[0]?.budget ?? 0;
  return (
    <div className="flex flex-col gap-1" data-testid="budget-sweep">
      {rows.map((row) => {
        const meta = STRATEGY_META[row.id];
        return (
          <div key={row.id} className="flex flex-col gap-1" data-testid={`sweep-${row.id}`}>
            <div className="flex items-center gap-2.5">
              <span title={meta.label} className="flex shrink-0" aria-hidden>
                <StrategyGlyph id={row.id} color={meta.color} size={11} />
              </span>
              <div
                role="radiogroup"
                aria-label={`${meta.label}: coverage of ${props.eventLabel} at each frame budget`}
                aria-describedby={`sweep-summary-${row.id}`}
                title={`${meta.label}: ${row.summary}`}
                className="flex h-4 flex-1 items-end gap-[2px]"
                onKeyDown={onRadioGroupKey}
              >
                {row.cells.map((c, i) => {
                  const on = c.budget === budget;
                  const inside = c.timestampsInside > 0;
                  return (
                    <button
                      key={c.budget}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      tabIndex={radioTabIndex(on, i, true)}
                      aria-label={`${c.budget} frames: ${
                        inside
                          ? `${c.timestampsInside} ${c.timestampsInside === 1 ? 'timestamp' : 'timestamps'} inside`
                          : 'no timestamp inside'
                      }`}
                      title={`${c.budget} frames: ${inside ? `${c.timestampsInside} inside` : 'none inside'}`}
                      data-budget={c.budget}
                      data-inside={c.timestampsInside}
                      onClick={() => props.onBudget(c.budget)}
                      className="group relative flex h-full flex-1 items-end justify-center rounded-[2px] outline-offset-2"
                    >
                      <span
                        className={`block w-full rounded-[1.5px] transition-colors duration-150 ${
                          inside ? 'h-full bg-event' : 'h-[3px] bg-white/20 group-hover:bg-white/40'
                        }`}
                      />
                      {on && (
                        <span
                          className="pointer-events-none absolute -inset-x-[1.5px] -inset-y-[3px] rounded-[3px] shadow-[inset_0_0_0_1.5px_var(--color-fg)]"
                          aria-hidden
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
            <p className="sr-only" id={`sweep-summary-${row.id}`}>
              {meta.label}: {row.summary}
            </p>
            {row.manual > 0 && (
              <p className="num pl-[21px] text-cap leading-relaxed text-muted">
                Algorithm output only: the {row.manual === 1 ? 'sample' : `${row.manual} samples`}{' '}
                you moved by hand {row.manual === 1 ? 'is' : 'are'} not included.
              </p>
            )}
          </div>
        );
      })}
      <div
        className="num relative ml-[21px] h-3.5 text-tag text-faint"
        data-testid="sweep-ticks"
        aria-hidden
      >
        {ticks(budget).map((t) => (
          <span
            key={t}
            className={`absolute -translate-x-1/2 ${t === budget ? 'font-semibold text-fg' : ''}`}
            style={{ left: `${((t - first + 0.5) / span) * 100}%` }}
          >
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}
