import type { ViewInstance } from 'react-native';

import { hasCoarsePointer } from '@/lib/pointer';

const CONTROL = '[tabindex="0"]';

/**
 * Backs the ref callbacks below for a web modal's overlay. On `animationstart`
 * it focuses the first match of `selectors`, tried in order, because focus on a
 * modal that is still entering is dropped
 * (docs/solutions/web-sheet-autofocus-dropped.md). It stops once focus is inside
 * the overlay, so a later child animation can't pull focus back.
 */
function focusOnReveal(view: ViewInstance | null, selectors: readonly string[]) {
  const overlay = view as unknown as HTMLElement | null;
  if (overlay == null) return;

  function stop() {
    overlay?.removeEventListener('animationstart', focusTarget);
  }
  function focusTarget() {
    if (overlay == null || overlay.contains(document.activeElement)) return stop();
    const target = selectors
      .map((selector) => overlay.querySelector<HTMLElement>(selector))
      .find((element) => element != null);
    if (target == null) return stop();
    target.focus();
    if (document.activeElement === target) stop();
  }

  overlay.addEventListener('animationstart', focusTarget);
  return stop;
}

export function focusControlOnReveal(view: ViewInstance | null) {
  return focusOnReveal(view, [CONTROL]);
}

/** A touch browser drops the keyboard for focus it didn't start, so it gets the first control. */
export function focusFieldOnReveal(view: ViewInstance | null) {
  return focusOnReveal(view, hasCoarsePointer() ? [CONTROL] : ['input, textarea', CONTROL]);
}
