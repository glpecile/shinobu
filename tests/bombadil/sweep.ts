import { isAction } from '@antithesishq/bombadil/actions';
import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { lastAction } from '@antithesishq/bombadil/browser/defaults/actions';

import { a11yOffenders } from './a11y.ts';
import {
  cutOffControls,
  failureNotices,
  isAppReady,
  isStuckBlank,
  pathname,
  splitWords,
} from './shared.ts';

const VIEWPORTS = [
  [320, 844],
  [379, 844],
  [380, 844],
  [390, 844],
  [639, 900],
  [640, 900],
  [767, 1024],
  [768, 1024],
  [844, 390],
  [1023, 800],
  [1024, 800],
  [1280, 800],
  [1920, 1080],
] as const;

const LOAD_MS = 1_500;

const viewport = extract(({ window }) => [window.innerWidth, window.innerHeight]);
const pageAge = extract(({ window }) => window.performance.now());

const openRoute = registerCustomAction('openRoute', async (_document, window, route: string) => {
  window.location.assign(route);
});

const atViewport = () =>
  VIEWPORTS.findIndex(
    ([width, height]) => viewport.current[0] === width && viewport.current[1] === height,
  );

const sweepDone = registerCustomAction('sweepDone', async () => {});

/** Takes each route through every viewport and stays on a broken viewport. */
export function sweepOver(routes: readonly string[]) {
  return actions(() => {
    const broken =
      isStuckBlank() ||
      [cutOffControls, splitWords, failureNotices, ...a11yOffenders].some(
        ({ current }) => current.length > 0,
      );
    if (!isAppReady.current || pageAge.current < LOAD_MS || broken) return ['Wait'];
    const last = lastAction.current;
    if (last != null && isAction(last, 'SetViewport')) return ['Wait'];
    const route = routes.indexOf(pathname.current);
    if (route < 0) return ['Wait'];
    const idx = atViewport();
    const next =
      idx < 0
        ? VIEWPORTS[route % 2 === 0 ? 0 : VIEWPORTS.length - 1]
        : VIEWPORTS[idx + (route % 2 === 0 ? 1 : -1)];
    if (next != null) return [{ SetViewport: { width: next[0], height: next[1] } }];
    const nextRoute = routes[route + 1];
    return [nextRoute == null ? sweepDone() : openRoute(nextRoute)];
  });
}
