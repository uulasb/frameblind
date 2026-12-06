import { normalizeEvent, type EventInterval } from '../lib/coverage';
import { neighbourAfterDelete, nextEventLabel, type MarkedEvent } from '../lib/events';
import {
  defaultConfigs,
  MAX_BUDGET,
  MIN_BUDGET,
  STRATEGY_IDS,
  usesBudget,
  type CustomConfig,
  type RandomConfig,
  type RateConfig,
  type StrategyId,
  type UniformConfig,
} from '../lib/sampling';
import type { Override } from '../lib/sampling/overrides';
import type { ResizeMode } from '../lib/xray/patchGeometry';

export interface XRayConfig {
  adapterId: string;
  targetWidth: number;
  targetHeight: number;
  patchSize: number;
  resizeMode: ResizeMode;
}

export interface Selection {
  strategy: StrategyId;
  /** Index in the strategy's original output, stable across manual replacement. */
  baseIndex: number;
}

export interface State {
  budget: number;
  active: StrategyId;
  /** Strategies with a lane on the timeline, in lane order. Never empty. */
  lanes: StrategyId[];
  /** Every lane opens up; otherwise only the active one does. */
  compare: boolean;
  uniform: UniformConfig;
  random: RandomConfig;
  rate: RateConfig;
  custom: CustomConfig;
  overrides: Record<StrategyId, Override[]>;
  /** Every marked event, in the order they were made. */
  events: MarkedEvent[];
  /** The event the lane edits, the I and O keys move, and Between, the stage and Measurements use. */
  activeEvent: string | null;
  /** Numbers event ids, so an id is never reused within a document. */
  eventSeq: number;
  selection: Selection | null;
  xray: XRayConfig;
}

const noOverrides = (): Record<StrategyId, Override[]> =>
  Object.fromEntries(STRATEGY_IDS.map((id) => [id, []])) as unknown as Record<
    StrategyId,
    Override[]
  >;

export const initialState: State = {
  budget: 8,
  active: 'uniform',
  lanes: ['uniform', 'random'],
  compare: true,
  ...defaultConfigs(),
  overrides: noOverrides(),
  events: [],
  activeEvent: null,
  eventSeq: 0,
  selection: { strategy: 'uniform', baseIndex: 0 },
  xray: {
    adapterId: 'generic-square-grid',
    targetWidth: 224,
    targetHeight: 224,
    patchSize: 16,
    resizeMode: 'stretch',
  },
};

export type Action =
  | { type: 'budget'; budget: number }
  | { type: 'active'; strategy: StrategyId }
  | { type: 'compare'; compare: boolean }
  | { type: 'uniform'; config: UniformConfig }
  | { type: 'seed'; seed: string }
  | { type: 'rate'; config: RateConfig }
  | { type: 'custom'; config: CustomConfig }
  | { type: 'lane'; strategy: StrategyId; on: boolean }
  /** Sets the active event's interval, makes one if none is active, or deletes it with null. */
  | { type: 'event'; event: EventInterval | null }
  | { type: 'event-add'; event: EventInterval; label?: string }
  | { type: 'event-select'; id: string | null }
  | { type: 'event-rename'; id: string; label: string }
  | { type: 'event-delete'; id: string }
  | { type: 'select'; selection: Selection | null }
  | { type: 'replace'; strategy: StrategyId; baseIndex: number; time: number }
  | { type: 'resetOverrides'; strategy: StrategyId; baseIndex?: number }
  | { type: 'xray'; patch: Partial<XRayConfig> }
  | { type: 'newVideo' };

export function clampBudget(n: number): number {
  if (!Number.isFinite(n)) return MIN_BUDGET;
  return Math.min(MAX_BUDGET, Math.max(MIN_BUDGET, Math.round(n)));
}

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'budget': {
      const budget = clampBudget(action.budget);
      if (budget === state.budget) return state;
      // A new budget changes every algorithmic timestamp, so manual replacements no longer apply.
      // A custom list does not depend on the budget and keeps its own.
      const selection =
        state.selection &&
        usesBudget(state.selection.strategy) &&
        state.selection.baseIndex >= budget
          ? { ...state.selection, baseIndex: budget - 1 }
          : state.selection;
      const overrides = noOverrides();
      overrides.custom = state.overrides.custom;
      return { ...state, budget, selection, overrides };
    }
    case 'active': {
      const selection = state.selection
        ? { ...state.selection, strategy: action.strategy }
        : { strategy: action.strategy, baseIndex: 0 };
      return { ...state, active: action.strategy, selection };
    }
    case 'compare':
      return { ...state, compare: action.compare };
    case 'uniform':
      if (action.config.endpoints === state.uniform.endpoints) return state;
      return {
        ...state,
        uniform: action.config,
        overrides: { ...state.overrides, uniform: [] },
      };
    case 'seed':
      return {
        ...state,
        random: { seed: action.seed },
        overrides: { ...state.overrides, random: [] },
      };
    case 'rate':
      if (action.config.fps === state.rate.fps && action.config.overCap === state.rate.overCap) {
        return state;
      }
      return { ...state, rate: action.config, overrides: { ...state.overrides, rate: [] } };
    case 'custom': {
      const c = state.custom;
      if (
        action.config.raw === c.raw &&
        action.config.unit === c.unit &&
        action.config.source === c.source
      ) {
        return state;
      }
      const selection =
        state.selection?.strategy === 'custom'
          ? { strategy: 'custom' as const, baseIndex: 0 }
          : state.selection;
      return {
        ...state,
        custom: action.config,
        selection,
        overrides: { ...state.overrides, custom: [] },
      };
    }
    case 'lane': {
      const has = state.lanes.includes(action.strategy);
      if (action.on) {
        const lanes = has
          ? state.lanes
          : STRATEGY_IDS.filter((id) => id === action.strategy || state.lanes.includes(id));
        return {
          ...state,
          lanes,
          active: action.strategy,
          selection: { strategy: action.strategy, baseIndex: 0 },
        };
      }
      if (!has || state.lanes.length <= 1) return state;
      const lanes = state.lanes.filter((id) => id !== action.strategy);
      const active = state.active === action.strategy ? lanes[0]! : state.active;
      const selection =
        state.selection?.strategy === action.strategy
          ? { strategy: active, baseIndex: 0 }
          : state.selection;
      return { ...state, lanes, active, selection };
    }
    case 'event': {
      const cur = activeEventOf(state);
      if (!action.event) return cur ? reducer(state, { type: 'event-delete', id: cur.id }) : state;
      if (!cur) return reducer(state, { type: 'event-add', event: action.event });
      const { start, end } = action.event;
      if (start === cur.start && end === cur.end) return state;
      return {
        ...state,
        events: state.events.map((e) => (e.id === cur.id ? { ...e, start, end } : e)),
      };
    }
    case 'event-add': {
      const seq = state.eventSeq + 1;
      const { start, end } = action.event;
      const label =
        action.label?.trim() || action.event.label?.trim() || nextEventLabel(state.events);
      const event: MarkedEvent = { id: `event-${seq}`, label, start, end };
      return { ...state, events: [...state.events, event], activeEvent: event.id, eventSeq: seq };
    }
    case 'event-select':
      if (action.id !== null && !state.events.some((e) => e.id === action.id)) return state;
      return action.id === state.activeEvent ? state : { ...state, activeEvent: action.id };
    case 'event-rename': {
      const label = action.label.trim();
      const cur = state.events.find((e) => e.id === action.id);
      if (!cur || !label || label === cur.label) return state;
      return {
        ...state,
        events: state.events.map((e) => (e.id === action.id ? { ...e, label } : e)),
      };
    }
    case 'event-delete': {
      if (!state.events.some((e) => e.id === action.id)) return state;
      const activeEvent =
        state.activeEvent === action.id
          ? neighbourAfterDelete(state.events, action.id)
          : state.activeEvent;
      return { ...state, events: state.events.filter((e) => e.id !== action.id), activeEvent };
    }
    case 'select':
      // The lane a sample was picked from becomes the active strategy.
      return {
        ...state,
        selection: action.selection,
        active: action.selection?.strategy ?? state.active,
      };
    case 'replace': {
      const rest = state.overrides[action.strategy].filter((o) => o.baseIndex !== action.baseIndex);
      return {
        ...state,
        overrides: {
          ...state.overrides,
          [action.strategy]: [...rest, { baseIndex: action.baseIndex, time: action.time }],
        },
      };
    }
    case 'resetOverrides':
      return {
        ...state,
        overrides: {
          ...state.overrides,
          [action.strategy]:
            action.baseIndex === undefined
              ? []
              : state.overrides[action.strategy].filter((o) => o.baseIndex !== action.baseIndex),
        },
      };
    case 'xray':
      return { ...state, xray: { ...state.xray, ...action.patch } };
    case 'newVideo':
      return {
        ...state,
        overrides: noOverrides(),
        events: [],
        activeEvent: null,
        selection: { strategy: state.active, baseIndex: 0 },
      };
  }
}

/**
 * Whether a document holds anything a reload would lose: a sampling setting, patch-geometry
 * setting, moved sample or annotation that differs from how the document opened. Which frame is
 * selected, which strategy is in front and which lanes show are navigation, not work.
 */
export function hasUnsavedWork(state: State, opened: State): boolean {
  const work = ({ budget, uniform, random, rate, custom, overrides, events, xray }: State) =>
    JSON.stringify({ budget, uniform, random, rate, custom, overrides, events, xray });
  return work(state) !== work(opened);
}

/** The event that edits and Between apply to, or null when none is active. */
export function activeEventOf(state: Pick<State, 'events' | 'activeEvent'>): MarkedEvent | null {
  return state.events.find((e) => e.id === state.activeEvent) ?? null;
}

/** A document's state as it opens, with the event that came with its video, if any. */
export function openingState(event: EventInterval | null, duration: number): State {
  if (!event) return initialState;
  return reducer(initialState, { type: 'event-add', event: normalizeEvent(event, duration) });
}
