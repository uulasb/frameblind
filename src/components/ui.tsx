import {
  Children,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { rovingIndex } from '../lib/roving';

export function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="py-5 first:pt-0">
      <h3 id={id} className="mb-2.5 text-ui font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

/**
 * Keyboard behaviour of a radio group: the arrows, Home and End move the focus to another radio
 * and choose it. With `tabIndex` from `radioTabIndex`, the group is a single tab stop.
 */
export function onRadioGroupKey(e: KeyboardEvent<HTMLElement>) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const radios = [
    ...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not(:disabled)'),
  ];
  const next = rovingIndex(e.key, radios.indexOf(e.target as HTMLElement), radios.length);
  if (next === null) return;
  e.preventDefault();
  e.stopPropagation();
  radios[next]!.focus();
  radios[next]!.click();
}

/** The chosen radio is the group's tab stop; with none chosen, the first one is. */
export const radioTabIndex = (on: boolean, index: number, anyOn: boolean) =>
  on || (!anyOn && index === 0) ? 0 : -1;

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const anyOn = options.some((o) => o.value === value);
  return (
    <div role="radiogroup" aria-label={label} className="seg" onKeyDown={onRadioGroupKey}>
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={radioTabIndex(on, i, anyOn)}
            onClick={() => onChange(o.value)}
            className="seg-opt"
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Numeric input that applies valid values as you type and normalises on blur. */
export function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  decimals = 0,
  suffix,
  className = '',
  hideLabel = false,
  inline = false,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  decimals?: number;
  suffix?: string;
  className?: string;
  hideLabel?: boolean;
  /** Label sits beside the field instead of above it. */
  inline?: boolean;
}) {
  const id = useId();
  const format = (v: number) => v.toFixed(decimals);
  const [text, setText] = useState(format(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(format(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, decimals]);

  return (
    <div className={`${inline ? 'flex items-center gap-2' : ''} ${className}`}>
      <label
        htmlFor={id}
        className={hideLabel ? 'sr-only' : inline ? 'text-muted' : 'mb-1 block text-cap text-muted'}
      >
        {label}
      </label>
      <div className="relative min-w-0 flex-1">
        <input
          id={id}
          className="field"
          style={suffix ? { paddingRight: 26 } : undefined}
          type="number"
          inputMode="decimal"
          value={text}
          min={min}
          max={max}
          step={step}
          onFocus={() => (focused.current = true)}
          onBlur={() => {
            focused.current = false;
            setText(format(value));
          }}
          onChange={(e) => {
            setText(e.target.value);
            const n = Number(e.target.value);
            if (e.target.value !== '' && Number.isFinite(n) && n >= min && n <= max) onChange(n);
          }}
        />
        {suffix && (
          <span className="num pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-cap text-faint">
            {suffix}
          </span>
        )}
      </div>
    </div>
  );
}

const UNIT = /^(.*\d)\s(s|ms|fps|kB|MB|px)$/;

/** A figure with its unit set quieter, so a column of values reads as a column of numbers. */
export function Quantity({ children }: { children: ReactNode }) {
  const parts = Children.toArray(children);
  const text = parts.every((p) => typeof p === 'string' || typeof p === 'number')
    ? parts.join('')
    : null;
  const match = text?.match(UNIT);
  if (!match) return <>{children}</>;
  return (
    <>
      {match[1]}
      <span className="unit">{match[2]}</span>
    </>
  );
}

export function Row({ k, children, title }: { k: ReactNode; children: ReactNode; title?: string }) {
  return (
    <div className="ledger-row flex items-baseline justify-between gap-4 py-1.5" title={title}>
      <dt className="text-muted">{k}</dt>
      <dd className="num text-right text-fg">
        <Quantity>{children}</Quantity>
      </dd>
    </div>
  );
}

export function Note({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <p className={`text-cap text-muted [text-wrap:pretty] ${className}`}>{children}</p>;
}
