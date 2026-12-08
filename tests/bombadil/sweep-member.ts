import { sweepOver } from './sweep.ts';

export * from './sweep-properties.ts';

/** Signed in: the tabs, the watchlist and books. */
export const sweep = sweepOver([
  '/',
  '/diary',
  '/search',
  '/settings',
  '/watchlist',
  '/details/hardcover/1001',
  '/person/hardcover/77',
]);
