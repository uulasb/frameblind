import { clamp, roundTime } from '../lib/time';
import { timeAtFraction, type TimeView } from '../lib/timeView';

/** Timestamp under a pointer position on a track that shows `view`. */
export const timeAt = (el: HTMLElement, clientX: number, view: TimeView) => {
  const rect = el.getBoundingClientRect();
  return roundTime(timeAtFraction(view, clamp((clientX - rect.left) / rect.width, 0, 1)));
};

/**
 * True where a single-key shortcut should not fire: while typing in a field, and anywhere inside
 * an open dialog, whose keys belong to the dialog and not to the workspace behind it.
 */
export const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    (target.tagName === 'INPUT' &&
      !['range', 'checkbox'].includes((target as HTMLInputElement).type)) ||
    target.closest('dialog[open]') !== null);

/** True for controls that Space already activates, so Space there must not also play or pause. */
export const activatesOnSpace = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (['BUTTON', 'SUMMARY', 'A'].includes(target.tagName) ||
    (target.tagName === 'INPUT' &&
      ['checkbox', 'radio'].includes((target as HTMLInputElement).type)));

/**
 * Closes the `<details>` menu an item belongs to. The item is hidden with the menu, so focus
 * goes back to the menu's button rather than being dropped on the page.
 */
export function closeMenu(item: HTMLElement): void {
  const menu = item.closest('details');
  if (!menu) return;
  menu.removeAttribute('open');
  menu.querySelector('summary')?.focus({ preventScroll: true });
}
