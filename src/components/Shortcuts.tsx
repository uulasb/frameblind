import { useEffect, useRef } from 'react';
import { CloseIcon } from './icons';

const GROUPS: { title: string; keys: [string[], string][] }[] = [
  {
    title: 'Playback',
    keys: [
      [['Space'], 'Play or pause'],
      [[',', '.'], 'Step back or forward about one frame'],
      [['←', '→'], 'Move the playhead while the ruler has focus. Shift for larger steps'],
    ],
  },
  {
    title: 'Samples',
    keys: [
      [['[', ']'], 'Previous or next sample of the active strategy'],
      [['R'], 'Move the selected sample to the playhead'],
      [['Alt', '←', '→'], 'Nudge the focused sample by one frame. Add Shift for half a second'],
      [['Esc'], 'Cancel a sample drag'],
    ],
  },
  {
    title: 'Event',
    keys: [[['I', 'O'], 'Set the event start or end at the playhead']],
  },
  {
    title: 'Timeline',
    keys: [
      [['+', '−'], 'Zoom in or out. Ctrl or ⌘ with the scroll wheel zooms at the pointer'],
      [['0'], 'Fit the whole clip'],
      [['E'], 'Zoom to the marked event'],
      [['B'], 'Open or close Between'],
    ],
  },
  {
    title: 'Token X-Ray',
    keys: [
      [['←', '↑', '→', '↓'], 'Move between patches on the grid. Shift extends the selection'],
      [['+', '−', '0'], 'Zoom the sequence, or fit it'],
      [['Esc'], 'Clear the selection, or close the unfold'],
    ],
  },
  {
    title: 'Frameblind',
    keys: [
      [['Ctrl/⌘', 'S'], 'Save the project (settings and measurements, not the video)'],
      [['?'], 'Show these shortcuts'],
      [['Esc'], 'Close a dialog or the Measurements drawer'],
    ],
  },
];

/** Every keyboard shortcut, grouped by what it acts on. Opens with ? from anywhere. */
export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="sheet w-[min(720px,calc(100vw-32px))]"
      aria-labelledby="shortcuts-title"
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      data-testid="shortcuts"
    >
      <div className="flex items-center justify-between px-6 pb-2 pt-5">
        <h2 id="shortcuts-title" className="text-title font-medium">
          Keyboard shortcuts
        </h2>
        <button
          type="button"
          className="btn btn-quiet btn-icon -mr-2"
          aria-label="Close shortcuts"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <div
        tabIndex={0}
        role="region"
        aria-label="Shortcut list"
        className="thin-scroll grid max-h-[min(70vh,560px)] gap-x-8 gap-y-5 overflow-y-auto px-6 pb-6 pt-2 sm:grid-cols-2"
      >
        {GROUPS.map((g) => (
          <div key={g.title}>
            <h3 className="label mb-2">{g.title}</h3>
            <dl className="flex flex-col gap-2">
              {g.keys.map(([keys, what]) => (
                <div key={what} className="grid grid-cols-[96px_1fr] items-start gap-3">
                  <dt className="flex flex-wrap gap-1">
                    {keys.map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </dt>
                  <dd className="text-cap leading-relaxed text-muted">{what}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </dialog>
  );
}
