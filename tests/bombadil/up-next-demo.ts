import { weighted, type ActionTemplate } from '@antithesishq/bombadil/browser';
import { waitOnce } from '@antithesishq/bombadil/browser/defaults/actions';

import {
  clickFingerprint,
  escapeKey,
  isAppReady,
  onRoutes,
  pageTitle,
  safeClicks,
  scrollNested,
  viewportResizes,
  waitForBoot,
} from './shared.ts';

export {
  noConsoleErrors,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from '@antithesishq/bombadil/browser/defaults/properties';
export {
  bootSplashDismisses,
  boundedDomNodes,
  neverStuckBlank,
  noErrorBoundary,
  noHorizontalOverflow,
} from './shared.ts';

export const demoTitlePresent = onRoutes(
  { '/up-next-demo': 'Continue Watching cards — Shinobu' },
  (title) => pageTitle.current === title,
);

const APP_SHELL_NAV_LABELS = new Set(['Home', 'Diary', 'Settings', 'Search']);

/** Drops AppShell nav clicks so the run stays on `/up-next-demo`. */
function isDemoClick(action: ActionTemplate): boolean {
  const name = clickFingerprint(action)?.accessibleName;
  return name == null || !APP_SHELL_NAV_LABELS.has(name);
}

export const demoActions = weighted([
  [1, waitForBoot],
  [
    1,
    weighted([
      [16, safeClicks.filter(isDemoClick)],
      [6, scrollNested],
      [4, viewportResizes],
      [2, escapeKey],
      [1, waitOnce],
    ]).when(() => isAppReady.current),
  ],
]);
