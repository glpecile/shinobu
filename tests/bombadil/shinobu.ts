import { extract } from '@antithesishq/bombadil/browser';

import { onRoutes, pageTitle } from './shared.ts';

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
  shinobuActions,
} from './shared.ts';

const TAB_EXPECTATIONS: Record<string, { title: string; navLabel: string }> = {
  '/': { title: 'Shinobu', navLabel: 'Home' },
  '/diary': { title: 'Diary — Shinobu', navLabel: 'Diary' },
  '/settings': { title: 'Settings — Shinobu', navLabel: 'Settings' },
  '/search': { title: 'Search — Shinobu', navLabel: 'Search' },
};

const activeNavLabels = extract((state) => {
  const nodes = state.document.querySelectorAll('[aria-current="page"]');
  return Array.from(nodes)
    .map((node) => node.getAttribute('aria-label') ?? node.textContent?.trim() ?? '')
    .filter((label) => label !== '');
});

/** Every top-level tab sets `document.title` soon after landing on it. */
export const tabTitleMatchesRoute = onRoutes(
  TAB_EXPECTATIONS,
  ({ title }) => pageTitle.current === title,
);

/** The `aria-current="page"` nav item matches the current top-level tab. */
export const activeNavMatchesRoute = onRoutes(TAB_EXPECTATIONS, ({ navLabel }) =>
  activeNavLabels.current.includes(navLabel),
);
