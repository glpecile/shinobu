import { extract } from '@antithesishq/bombadil/browser';
import { noOffenders } from './shared.ts';

const CONTROLS =
  'button, a[href], input, textarea, select, [role="button"], [role="link"], [role="tab"], [role="switch"], [role="radio"], [role="slider"]';

function isShown(el: Element, window: Window) {
  if (el.closest('[inert], [aria-hidden="true"]') != null) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;
  for (let node: Element | null = el; node != null; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
  }
  return true;
}

function label(el: Element) {
  const own = el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40);
  if (own) return own;
  const named = el.closest('[aria-label]')?.getAttribute('aria-label');
  const kind = `${el.tagName.toLowerCase()}[${el.getAttribute('role') ?? ''}]`;
  return named ? `${kind} in ${named}` : kind;
}

function visibleControls({ document, window }: { document: Document; window: Window }) {
  return [...document.querySelectorAll(CONTROLS)].filter(
    (el) => el.getAttribute('tabindex') !== '-1' && isShown(el, window),
  );
}

const unnamedControls = extract((state) => {
  const { document } = state;
  const offenders = new Set<string>();
  for (const el of visibleControls(state)) {
    const type = el.getAttribute('type');
    if (type === 'hidden') continue;
    if (el.getAttribute('aria-label')?.trim()) continue;
    const by = el.getAttribute('aria-labelledby');
    if (by?.split(/\s+/).some((id) => document.getElementById(id)?.textContent?.trim())) continue;
    if (el.getAttribute('title')?.trim()) continue;
    if (el.querySelector('img[alt]:not([alt=""])') != null) continue;
    if (el.textContent?.trim()) continue;
    if (el instanceof HTMLInputElement && ['submit', 'button', 'reset'].includes(type ?? '')) {
      if (el.value.trim()) continue;
    } else if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement
    ) {
      if (
        el.labels != null &&
        [...el.labels].some(
          (lbl) => lbl.textContent?.trim() || lbl.getAttribute('aria-label')?.trim(),
        )
      ) {
        continue;
      }
      if ('placeholder' in el && el.placeholder.trim()) continue;
    }
    offenders.add(label(el));
  }
  return [...offenders];
});

const smallTargets = extract((state) => {
  const MIN = 24 - 0.5;
  const small = (el: Element) => {
    const rect = el.getBoundingClientRect();
    return rect.width < MIN || rect.height < MIN;
  };
  const offenders = new Set<string>();
  for (const el of visibleControls(state)) {
    if (!small(el)) continue;
    const parent = el.parentElement;
    if (el.matches('a, [role="link"]') && parent != null) {
      const own = [...parent.childNodes]
        .filter((node) => node.nodeType === 3)
        .map((node) => node.textContent ?? '')
        .join('')
        .trim();
      if (own) continue;
    }
    if (el instanceof HTMLInputElement) {
      const wrapper = el.closest('label');
      if (wrapper != null && !small(wrapper)) continue;
    }
    offenders.add(label(el));
  }
  return [...offenders];
});

const duplicateIds = extract((state) => {
  const offenders = new Set<string>();
  const seen = new Set<string>();
  for (const el of state.document.querySelectorAll('[id]')) {
    if (el.id === '') continue;
    if (seen.has(el.id)) offenders.add(el.id);
    seen.add(el.id);
  }
  return [...offenders];
});

const nestedControls = extract((state) => {
  const controls = visibleControls(state);
  const offenders = new Set<string>();
  for (const el of controls) {
    for (let up = el.parentElement; up != null; up = up.parentElement) {
      if (controls.includes(up)) {
        offenders.add(label(el));
        break;
      }
    }
  }
  return [...offenders];
});

const unnamedProgress = extract((state) => {
  const offenders = new Set<string>();
  for (const el of state.document.querySelectorAll('[role="progressbar"]')) {
    if (!isShown(el, state.window)) continue;
    if (['aria-label', 'aria-labelledby', 'title'].some((a) => el.getAttribute(a)?.trim()))
      continue;
    offenders.add(label(el));
  }
  return [...offenders];
});

/** Accessibility checks the sweep waits on. */
export const a11yOffenders = [
  unnamedControls,
  smallTargets,
  duplicateIds,
  nestedControls,
  unnamedProgress,
];

/** Every visible control has an accessible name. */
export const everyControlHasAName = noOffenders(unnamedControls);

/** Every visible control is at least 24 by 24 CSS pixels. */
export const everyTargetIsTappable = noOffenders(smallTargets);

/** No two elements share an id. */
export const idsAreUnique = noOffenders(duplicateIds);

/** No visible control sits inside another. */
export const controlsAreNotNested = noOffenders(nestedControls);

/** Every visible progress bar has a name. */
export const progressHasAName = noOffenders(unnamedProgress);
