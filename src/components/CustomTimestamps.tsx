import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  countEntries,
  MAX_CUSTOM,
  parseCustom,
  type CustomConfig,
  type CustomEntry,
  type CustomParse,
  type CustomUnit,
  type EntryStatus,
} from '../lib/sampling';
import { formatTime, isAtClipEnd } from '../lib/time';
import { CloseIcon, FileIcon, StrategyGlyph } from './icons';
import { STRATEGY_META } from './strategyMeta';
import { Segmented } from './ui';

const REASON: Record<Exclude<EntryStatus, 'ok'>, string> = {
  invalid: 'not a timestamp',
  negative: 'before 0',
  'beyond-end': 'after the end',
  duplicate: 'duplicate',
  'over-limit': `beyond the first ${MAX_CUSTOM}`,
};

const FORMAT: Record<CustomParse['format'], string> = {
  empty: '',
  list: 'Plain list',
  csv: 'CSV',
  json: 'JSON',
};

/** The list as read: what was used, what was left out and why, and anything changed. */
export function describeParse(parse: CustomParse, duration: number): string[] {
  const c = countEntries(parse);
  const lines: string[] = [];
  if (parse.format !== 'empty') {
    lines.push(
      `${FORMAT[parse.format]}${parse.field ? `, ${parse.positionKind === 'item' ? 'key' : 'column'} “${parse.field}”` : ''}: ${c.read} ${c.read === 1 ? 'entry' : 'entries'} read, ${c.used} used.`,
    );
  }
  if (parse.reordered) lines.push('Sorted into time order.');
  if (parse.rounded) {
    lines.push(`${parse.rounded} ${parse.rounded === 1 ? 'value' : 'values'} rounded to 1 µs.`);
  }
  if (c.beyondEnd)
    lines.push(`The clip ends at ${formatTime(duration)}; later values are left out.`);
  if (parse.times.some((t) => isAtClipEnd(t, duration))) {
    lines.push(
      `${formatTime(duration)} is the clip’s exact end. It is kept as requested and shows the last frame the browser can present.`,
    );
  }
  return lines;
}

const where = (parse: CustomParse, e: CustomEntry) => `${parse.positionKind} ${e.position}`;

/**
 * Paste or import a list of timestamps. Nothing is changed in place: the text stays as given,
 * and every entry that is not used is listed with its reason.
 */
export function CustomTimestampsDialog(props: {
  open: boolean;
  config: CustomConfig;
  duration: number;
  onApply: (config: CustomConfig) => void;
  onClose: () => void;
}) {
  const { open, config, duration } = props;
  const ref = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const textId = useId();
  const summaryId = useId();
  const [draft, setDraft] = useState(config);
  const [readError, setReadError] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setDraft(config);
      setReadError(null);
      d.showModal();
    }
    if (!open && d.open) d.close();
    // The draft starts from the applied list each time the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const parse = useMemo(
    () => parseCustom(draft.raw, draft.unit, duration),
    [draft.raw, draft.unit, duration],
  );
  const counts = countEntries(parse);
  const excluded = parse.entries.filter((e) => e.status !== 'ok');
  const notes = describeParse(parse, duration);

  const importFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const raw = await file.text();
      setDraft((d) => ({ ...d, raw, source: file.name }));
      setReadError(null);
    } catch {
      setReadError(`${file.name} could not be read.`);
    }
  };

  const meta = STRATEGY_META.custom;
  return (
    <dialog
      ref={ref}
      className="sheet w-[min(640px,calc(100vw-32px))]"
      aria-labelledby={`${textId}-title`}
      onClose={props.onClose}
      onClick={(e) => e.target === e.currentTarget && props.onClose()}
      data-testid="custom-dialog"
    >
      <div className="flex items-center justify-between px-6 pb-2 pt-5">
        <h2 id={`${textId}-title`} className="flex items-center gap-2 text-title font-medium">
          <StrategyGlyph id="custom" color={meta.color} size={16} />
          Custom timestamps
        </h2>
        <button
          type="button"
          className="btn btn-quiet btn-icon -mr-2"
          aria-label="Close custom timestamps"
          onClick={props.onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <div className="flex flex-col gap-3 px-6 pb-5 pt-1">
        <p className="text-cap leading-relaxed text-muted">
          Paste the timestamps your pipeline sampled, or import a CSV or JSON file. One per line, or
          separated by commas; <span className="num">m:ss.mmm</span> also works. CSV needs a column
          named time, timestamp, seconds or pts_time; JSON an array of numbers or of objects with a
          time key.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-quiet h-8"
            onClick={() => fileRef.current?.click()}
          >
            <FileIcon />
            Import file…
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.json,.txt,.tsv,text/csv,application/json,text/plain"
            className="hidden"
            data-testid="custom-file"
            onChange={importFile}
          />
          {draft.source && (
            <span className="num truncate text-cap text-faint" data-testid="custom-source">
              {draft.source}
            </span>
          )}
          <span className="ml-auto">
            <Segmented<CustomUnit>
              label="Unit"
              value={draft.unit}
              options={[
                { value: 's', label: 'Seconds' },
                { value: 'ms', label: 'Milliseconds' },
              ]}
              onChange={(unit) => setDraft((d) => ({ ...d, unit }))}
            />
          </span>
        </div>
        <label htmlFor={textId} className="sr-only">
          Timestamps
        </label>
        <textarea
          id={textId}
          className="field num thin-scroll h-40 resize-y !py-2 font-normal leading-relaxed"
          spellCheck={false}
          placeholder={'0.0\n1.5\n3.0'}
          value={draft.raw}
          aria-describedby={summaryId}
          data-testid="custom-input"
          onChange={(e) =>
            setDraft((d) => ({
              ...d,
              raw: e.target.value,
              source: d.source && !d.source.endsWith(', edited') ? `${d.source}, edited` : d.source,
            }))
          }
        />
        <div
          id={summaryId}
          aria-live="polite"
          className="flex flex-col gap-1.5"
          data-testid="custom-summary"
        >
          {readError && <p className="text-cap text-fault">{readError}</p>}
          {parse.error && <p className="text-cap text-fault">{parse.error}</p>}
          {notes.map((n) => (
            <p key={n} className="num text-cap text-muted">
              {n}
            </p>
          ))}
          {parse.warnings.map((w) => (
            <p key={w} className="text-cap text-fg">
              {w}
            </p>
          ))}
          {excluded.length > 0 && (
            <div>
              <p className="num text-cap text-fg">
                Left out: {excluded.length}
                {counts.duplicate ? `, ${counts.duplicate} of them duplicates` : ''}
              </p>
              <ul
                className="thin-scroll num mt-1 flex max-h-28 flex-col gap-0.5 overflow-y-auto text-cap text-faint"
                data-testid="custom-excluded"
              >
                {excluded.slice(0, 200).map((e, i) => (
                  <li key={i}>
                    {where(parse, e)}: <span className="text-muted">{e.text}</span>,{' '}
                    {e.status === 'duplicate'
                      ? `duplicate of ${parse.positionKind} ${e.duplicateOf}`
                      : REASON[e.status as Exclude<EntryStatus, 'ok'>]}
                  </li>
                ))}
                {excluded.length > 200 && <li>and {excluded.length - 200} more</li>}
              </ul>
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 pt-1">
          <button type="button" className="btn btn-quiet h-8" onClick={props.onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary h-8"
            disabled={counts.used === 0}
            data-testid="custom-apply"
            onClick={() => props.onApply(draft)}
          >
            {counts.used === 0
              ? 'No timestamps to use'
              : `Use ${counts.used} ${counts.used === 1 ? 'timestamp' : 'timestamps'}`}
          </button>
        </div>
      </div>
    </dialog>
  );
}
