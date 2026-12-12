import * as Effect from 'effect/Effect';

import { Provider } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import type { ReleaseUpNextInput, UpNextRelease } from './types';

/** Letterboxd's scraped watchlist has no dates (2 TMDB calls/film); cap bounds bursts on large watchlists. */
const LETTERBOXD_RESOLVE_CAP = 30;

const RESOLVE_CONCURRENCY = 4;

const RENDERED_KINDS: ReadonlyArray<UpNextRelease['kind']> = ['theatrical', 'digital'];

/** Keeps yearless films (Letterboxd omits year on announced-but-unscheduled titles) and filters against local year. */
export function selectReleaseCandidates(
  films: readonly NormalizedMediaItem[],
  now: Date,
): NormalizedMediaItem[] {
  const currentYear = now.getFullYear();
  return films
    .filter((film) => film.year == null || film.year >= currentYear)
    .slice(0, LETTERBOXD_RESOLVE_CAP);
}

/** Reads each candidate's release dates. A film that fails to resolve contributes nothing. */
export function letterboxdReleaseInputs(
  films: readonly NormalizedMediaItem[],
  now: Date,
  resolve: (film: NormalizedMediaItem) => Effect.Effect<NormalizedMediaItem | null, unknown>,
): Effect.Effect<ReleaseUpNextInput[]> {
  return Effect.forEach(
    selectReleaseCandidates(films, now),
    (film) => resolve(film).pipe(Effect.catch(() => Effect.succeed(null))),
    { concurrency: RESOLVE_CONCURRENCY },
  ).pipe(
    Effect.map((resolved) => resolved.flatMap((film) => (film == null ? [] : releaseInputs(film)))),
  );
}

function releaseInputs(film: NormalizedMediaItem): ReleaseUpNextInput[] {
  const calendar = film.releaseCalendar;
  if (calendar == null) return [];
  return RENDERED_KINDS.flatMap((kind) => {
    const date = calendar[kind];
    return date == null ? [] : [{ item: film, kind, date, source: Provider.Letterboxd }];
  });
}
