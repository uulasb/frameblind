import { flushSync } from 'react-dom';

/** Runs a state change as a view transition where the browser has one and motion is welcome. */
export function transition(change: () => void) {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => {
      ready: Promise<void>;
      finished: Promise<void>;
      skipTransition?: () => void;
    };
  };
  if (!doc.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    change();
    return;
  }
  // Marked while it plays: the browser holds pointer input until the move has landed.
  const root = document.documentElement;
  root.dataset.moving = '';
  let applied = false;
  const apply = () => {
    if (applied) return;
    applied = true;
    flushSync(change);
  };
  const move = doc.startViewTransition(apply);
  // A move the browser skips (a resize mid-flight, say) still applies the change; only the animation is lost.
  move.ready.catch(() => undefined);
  // A busy page can hold the snapshot back; the change itself never waits on it for long.
  setTimeout(() => {
    if (applied) return;
    move.skipTransition?.();
    apply();
  }, 400);
  void move.finished.finally(() => delete root.dataset.moving);
}
