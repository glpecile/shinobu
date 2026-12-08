import { sweepOver } from './sweep.ts';

export * from './sweep-properties.ts';

/** Signed out: the pages of one title, person or studio. */
export const sweep = sweepOver([
  '/details/tmdb/tv-1396',
  '/details/tmdb/movie-120',
  '/episode/tmdb/tv-1396/1/1',
  '/person/tmdb/17419',
  '/studio/tmdb/420',
]);
