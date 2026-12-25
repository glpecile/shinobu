import { always, eventually, now, type Cell, type Formula } from '@antithesishq/bombadil';
import { isAction, type ActionGenerator } from '@antithesishq/bombadil/actions';
import {
  actions,
  extract,
  weighted,
  type ActionTemplate,
  type Fingerprint,
} from '@antithesishq/bombadil/browser';
import {
  back,
  clicks,
  forward,
  inputs,
  lastAction,
  reload,
  waitOnce,
} from '@antithesishq/bombadil/browser/defaults/actions';

const hasBootLoader = extract((state) => state.document.getElementById('boot-loader') !== null);

/** True only after `#boot-loader` has detached and React has mounted into `#root`. */
export const isAppReady = extract((state) => {
  if (state.document.getElementById('boot-loader') !== null) return false;
  const root = state.document.getElementById('root');
  return root !== null && root.childElementCount > 0;
});

export const pathname = extract((state) => state.window.location.pathname);

export const pageTitle = extract((state) => state.document.title);

const bodyText = extract((state) => state.document.body?.innerText ?? '');

/** Controls a person can see only part of, and scroll rails too thin to show one. */
export const cutOffControls = extract((state) => {
  const { document, window } = state;
  const SLACK = 2;
  const MIN_RAIL = 44;
  const offenders = new Set<string>();
  if (
    document.documentElement != null &&
    document.documentElement.scrollWidth > window.innerWidth + 1
  )
    offenders.add('the page');
  for (const el of document.querySelectorAll('button, a[href], input, textarea, [role="button"]')) {
    if (el.closest('[inert], [aria-hidden="true"]') != null) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const name = el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40) ?? el.tagName;
    let left = 0;
    let right = window.innerWidth;
    let thinRail = false;
    let scrolls = false;
    for (let box = el.parentElement; box != null; box = box.parentElement) {
      const { overflowX } = window.getComputedStyle(box);
      if (overflowX === 'visible') continue;
      const clip = box.getBoundingClientRect();
      if (overflowX === 'auto' || overflowX === 'scroll') {
        if (box.scrollWidth > box.clientWidth + 1) {
          scrolls = true;
          thinRail ||= box.clientWidth < MIN_RAIL && box.clientHeight > 0;
        }
      }
      left = Math.max(left, clip.left);
      right = Math.min(right, clip.right);
    }
    if (thinRail) offenders.add(name);
    const shown = Math.min(rect.right, right) - Math.max(rect.left, left);
    if (!scrolls && shown > SLACK && shown < rect.width - SLACK) offenders.add(name);
  }
  return [...offenders];
});

/** Large text whose words the browser broke mid-word to fit a narrow box. */
export const splitWords = extract((state) => {
  const { document, window } = state;
  const MIN_FONT = 20;
  const split = new Set<string>();
  const SHOW_TEXT = 4;
  if (document.body == null) return [];
  const walker = document.createTreeWalker(document.body, SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node != null; node = walker.nextNode()) {
    const el = node.parentElement;
    if (el == null || el.closest('[inert], [aria-hidden="true"]') != null) continue;
    if (Number.parseFloat(window.getComputedStyle(el).fontSize) < MIN_FONT) continue;
    for (const word of (node.textContent ?? '').matchAll(/[\p{Script=Latin}\p{N}’']{2,}/gu)) {
      range.setStart(node, word.index);
      range.setEnd(node, word.index + word[0].length);
      const tops = [...range.getClientRects()].map((line) => Math.round(line.top));
      if (new Set(tops).size > 1) split.add(word[0]);
    }
  }
  return [...split];
});

// Live elements: `resources.dom_nodes` also counts detached nodes until GC runs.
const elementCount = extract((state) => state.document.getElementsByTagName('*').length);

/**
 * Once the app is ready and `bad` holds, `good` must follow within `seconds`,
 * unless the app reloads or leaves the ready state first.
 */
function recovers(bad: () => boolean, good: () => boolean, seconds: number): Formula {
  return now(() => isAppReady.current && bad()).implies(
    eventually(() => !isAppReady.current || lastAction.current === 'Reload' || good()).within(
      seconds,
      'seconds',
    ),
  );
}

/** Requires a list of offending elements or notices to clear within 5 seconds. */
export function noOffenders(offenders: Cell<string[]>): Formula {
  return always(
    recovers(
      () => offenders.current.length > 0,
      () => offenders.current.length === 0,
      5,
    ),
  );
}

const FAILURE_NOTICE_PATTERN = /Something broke|Search failed|Couldn’t (?:load|display) .*/g;

export const failureNotices = extract(
  (state) => state.document.body?.innerText.match(FAILURE_NOTICE_PATTERN) ?? [],
);

/** Holds `check` on each route in `expected`, allowing 6s after landing on it. */
export function onRoutes<T>(expected: Record<string, T>, check: (value: T) => boolean): Formula {
  return always(() => {
    if (!isAppReady.current) return true;
    const currentPath = pathname.current;
    const value = expected[currentPath];
    if (value == null) return true;
    return recovers(
      () => !check(value),
      () => pathname.current !== currentPath || check(value),
      6,
    );
  });
}

/** The boot splash overlay must always finish dismissing after page load. */
export const bootSplashDismisses: Formula = always(
  now(() => hasBootLoader.current).implies(
    eventually(() => !hasBootLoader.current).within(15, 'seconds'),
  ),
);

/** React error boundaries must never surface during exploration. */
export const noErrorBoundary: Formula = always(() => failureNotices.current.length === 0);

const isBlank = () => bodyText.current.trim().length === 0;

export const isStuckBlank = () => !hasBootLoader.current && isBlank();

/** Once the boot splash is gone, the page must never stay blank, mounted or not. */
export const neverStuckBlank: Formula = always(
  now(isStuckBlank).implies(
    eventually(() => hasBootLoader.current || lastAction.current === 'Reload' || !isBlank()).within(
      6,
      'seconds',
    ),
  ),
);

/** Every control on screen is whole: no viewport clips one at the side. */
export const noCutOffControls: Formula = noOffenders(cutOffControls);

export const noFailureNotices: Formula = noOffenders(failureNotices);

/** Large text never breaks in the middle of a word. */
export const noSplitWords: Formula = noOffenders(splitWords);

const MAX_ELEMENTS = 12_000;
export const boundedDomNodes: Formula = always(() => elementCount.current <= MAX_ELEMENTS);

/**
 * Clicks that leave the app or send credentials to a real provider. Provider
 * sheets stay closed: a click aimed under one can land on its Connect button
 * while it animates in.
 */
const UNSAFE_CLICK_PATTERNS = [
  /\b(simkl|trakt|anilist|letterboxd|serializd|hardcover|tmdb|themoviedb|imdb|myanimelist|reddit|4chan|github|tampermonkey)\b/i,
  /\bsave\s*&\s*connect\b/i,
  /\bsave token\b/i,
  /\b(open|view|create) on\b/i,
  /\bsign into\b/i,
];

/** Bombadil's `clicks` emits only `Click`. */
export function clickFingerprint(action: ActionTemplate): Fingerprint | null {
  return isAction(action, 'Click') ? action.Click.fingerprint : null;
}

function isSafeClick(action: ActionTemplate): boolean {
  const fp = clickFingerprint(action);
  if (fp == null) return true;
  if (fp.href != null && /^https?:\/\//i.test(fp.href)) return false;
  return ![fp.accessibleName, fp.textContent, fp.href].some(
    (label) => label != null && UNSAFE_CLICK_PATTERNS.some((pattern) => pattern.test(label)),
  );
}

export const safeClicks: ActionGenerator<ActionTemplate> = clicks.filter(isSafeClick);

/** Vertical scroll containers with room to move, as wheel origins at their centres. */
const scrollContainers = extract((state) =>
  Array.from(state.document.querySelectorAll('div')).flatMap((el) => {
    const room = el.scrollHeight - el.clientHeight;
    if (room < 1) return [];
    const { overflowY } = state.window.getComputedStyle(el);
    if (overflowY !== 'auto' && overflowY !== 'scroll') return [];
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return [];
    return [
      {
        origin: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
        below: room - el.scrollTop,
        above: el.scrollTop,
        page: rect.height / 2,
      },
    ];
  }),
);

/** Scrolls the app's nested containers; the document body never scrolls. */
export const scrollNested: ActionGenerator<ActionTemplate> = actions(() =>
  scrollContainers.current.flatMap(({ origin, below, above, page }): ActionTemplate[] => [
    ...(below >= 1 ? [{ Scroll: { origin, delta: { x: 0, y: Math.min(page, below) } } }] : []),
    ...(above >= 1 ? [{ Scroll: { origin, delta: { x: 0, y: -Math.min(page, above) } } }] : []),
  ]),
);

/** Viewports spanning mobile, the `md` (768px) sidebar breakpoint, and desktop. */
export const viewportResizes: ActionGenerator<ActionTemplate> = actions(() => [
  { SetViewport: { width: 390, height: 844 } },
  { SetViewport: { width: 640, height: 800 } },
  { SetViewport: { width: 768, height: 900 } },
  { SetViewport: { width: 1280, height: 800 } },
]);

export const escapeKey: ActionGenerator<ActionTemplate> = actions(() => [
  { PressKey: { code: 27 } },
]);

/** Waits while the app is booting or reloading. */
export const waitForBoot: ActionGenerator<ActionTemplate> = actions(() => ['Wait']).when(
  () => !isAppReady.current,
);

export const shinobuActions: ActionGenerator<ActionTemplate> = weighted([
  [1, waitForBoot],
  [
    1,
    weighted([
      [24, safeClicks],
      [8, inputs],
      [8, scrollNested],
      [4, escapeKey],
      [4, viewportResizes],
      [2, back],
      [2, forward],
      [1, reload],
      [2, waitOnce],
    ]).when(() => isAppReady.current),
  ],
]);
