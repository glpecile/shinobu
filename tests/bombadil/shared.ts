import { always, eventually, now, type Formula } from '@antithesishq/bombadil';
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

const pathname = extract((state) => state.window.location.pathname);

export const pageTitle = extract((state) => state.document.title);

const bodyText = extract((state) => state.document.body?.innerText ?? '');

const hasHorizontalOverflow = extract((state) => {
  const root = state.document.documentElement;
  if (!root) return false;
  // 1px rounding tolerance
  return root.scrollWidth > state.window.innerWidth + 1;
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

const ERROR_BOUNDARY_HEADINGS = [
  'Something broke',
  'Couldn’t display your diary',
  'Couldn’t display your watchlist',
  'Couldn’t display this season',
  'Couldn’t load this episode',
  'Couldn’t load this person',
  'Couldn’t load this studio',
  'Couldn’t load your lists',
  'Couldn’t load this list',
  'Search failed',
];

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
export const noErrorBoundary: Formula = always(() => {
  const text = bodyText.current;
  return ERROR_BOUNDARY_HEADINGS.every((heading) => !text.includes(heading));
});

const isBlank = () => bodyText.current.trim().length === 0;

/** Once the boot splash is gone, the page must never stay blank, mounted or not. */
export const neverStuckBlank: Formula = always(
  now(() => !hasBootLoader.current && isBlank()).implies(
    eventually(() => hasBootLoader.current || lastAction.current === 'Reload' || !isBlank()).within(
      6,
      'seconds',
    ),
  ),
);

/** Responsive layouts must not create horizontal document overflow at any tested viewport. */
export const noHorizontalOverflow: Formula = always(
  recovers(
    () => hasHorizontalOverflow.current,
    () => !hasHorizontalOverflow.current,
    5,
  ),
);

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
    ...(below >= 1 ? [{ ScrollDown: { origin, distance: Math.min(page, below) } }] : []),
    ...(above >= 1 ? [{ ScrollUp: { origin, distance: Math.min(page, above) } }] : []),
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
