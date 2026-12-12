import * as Effect from 'effect/Effect';

import { Provider } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';
import type { ProviderWriteResult } from '@/lib/providers/types';
import { ProviderDecodeError, type ProviderError } from '@/lib/providers/errors';
import { traktAuthedRequest } from './api';
import type { TraktDeps } from './deps';
import type { TraktIds } from './normalize';

export interface TraktLogOptions {
  /** ISO instant; omitted = Trakt records "now". */
  watchedAt?: string;
  /** A single TV episode watch. Mutually exclusive with `episodes`. */
  episode?: { season: number; number: number };
  /**
   * One or more TV episode watches for the same show (a whole-season batch is
   * one `/sync/history` POST). Mutually exclusive with `episode`. An episode's
   * own `watchedAt` replaces the batch's.
   */
  episodes?: Array<{ season: number; number: number; watchedAt?: string }>;
}

/**
 * `/sync/watchlist` reports per-category counts for what it *added* and what
 * was *already there*, plus the ids it could not match. That `existing` count
 * is the idempotency signal plan 0031 R16 requires: a re-add is reported from
 * the write response itself, never from a membership read issued beforehand.
 */
interface TraktWatchlistCounts {
  movies: number;
  shows: number;
  /** Sent only for season/episode-level adds, which this adapter never makes. */
  seasons?: number;
  episodes?: number;
}

interface TraktSyncWatchlistResponse {
  added: TraktWatchlistCounts;
  existing: TraktWatchlistCounts;
  not_found: { movies: unknown[]; shows: unknown[]; seasons?: unknown[]; episodes?: unknown[] };
}

/**
 * `/sync/watchlist/remove` mirrors the add's shape with `deleted` in place of
 * `added` — and, notably, with no `existing` counterpart: "it wasn't there" is
 * reported as zero deletions, not as its own field.
 */
interface TraktSyncWatchlistRemoveResponse {
  deleted: TraktWatchlistCounts;
  not_found: { movies: unknown[]; shows: unknown[]; seasons?: unknown[]; episodes?: unknown[] };
}

interface TraktSyncHistoryResponse {
  added: { movies: number; episodes: number };
  not_found: { movies: unknown[]; shows: unknown[]; episodes: unknown[] };
}

function idsFor(item: NormalizedMediaItem): TraktIds | null {
  // /sync/history matches on any of these; tvdb/imdb are what ani.zip-mapped
  // anime carry when Trakt's own id isn't known yet (plan 0011 decision 5).
  const { trakt, tmdb, tvdb, imdb } = item.externalIds;
  if (trakt == null && tmdb == null && tvdb == null && imdb == null) return null;
  return {
    ...(trakt != null ? { trakt } : {}),
    ...(tmdb != null ? { tmdb } : {}),
    ...(tvdb != null ? { tvdb } : {}),
    ...(imdb != null ? { imdb } : {}),
  };
}

/**
 * The Trakt write adapter `useLogMedia` (todos/005) fans out to. Movies (and
 * anime films — MOVIE to Trakt, per routing.ts) post as movie history;
 * TV posts one watched episode.
 *
 * The outcome is read three ways, exactly like the watchlist add (R16): a
 * non-empty `not_found` fails naming the item (nothing matched); `added > 0`
 * is the log landing; and **matched-but-added-0 is a reasoned skip, not a
 * failure** — Trakt's "Disable Multiple Plays" account setting makes a rewatch
 * play come back `added: 0` with an empty `not_found`, and the old any-zero →
 * "matched no items" read misreported that account policy as a bad id
 * (observed live, 2026-07-30).
 */
export function logToTrakt(
  deps: TraktDeps,
  item: NormalizedMediaItem,
  options: TraktLogOptions = {},
): Effect.Effect<ProviderWriteResult, ProviderError> {
  const ids = idsFor(item);
  if (ids == null) {
    return Effect.fail(
      new ProviderDecodeError({
        provider: Provider.Trakt,
        detail: `"${item.title}" has no trakt/tmdb/tvdb/imdb id to log against`,
      }),
    );
  }

  const isMovie = item.type === 'MOVIE' || (item.type === 'ANIME' && item.isFilm === true);
  let body: unknown;

  if (isMovie) {
    body = {
      movies: [{ ids, ...(options.watchedAt ? { watched_at: options.watchedAt } : {}) }],
    };
  } else if (item.type === 'TV' || item.type === 'ANIME') {
    // Unify single vs batch: a single `episode` is a one-element batch.
    const batch: TraktLogOptions['episodes'] | null =
      options.episodes ?? (options.episode != null ? [options.episode] : null);
    if (batch == null || batch.length === 0) {
      return Effect.fail(
        new ProviderDecodeError({
          provider: Provider.Trakt,
          detail: `logging TV "${item.title}" requires an episode (season/number)`,
        }),
      );
    }
    // Group by season so a whole-season log is one request, not N — Trakt's
    // /sync/history body is seasons[].episodes[].
    const bySeason = new Map<number, Array<{ number: number; watched_at?: string }>>();
    for (const { season, number, watchedAt = options.watchedAt } of batch) {
      const bucket = bySeason.get(season) ?? [];
      bucket.push({ number, ...(watchedAt ? { watched_at: watchedAt } : {}) });
      bySeason.set(season, bucket);
    }
    body = {
      shows: [
        {
          ids,
          seasons: [...bySeason].map(([season, seasonEpisodes]) => ({
            number: season,
            episodes: seasonEpisodes,
          })),
        },
      ],
    };
  } else {
    return Effect.fail(
      new ProviderDecodeError({
        provider: Provider.Trakt,
        detail: `media type ${item.type} does not route to Trakt (routing.ts should have filtered it)`,
      }),
    );
  }

  return traktAuthedRequest<TraktSyncHistoryResponse>(deps, '/sync/history', {
    method: 'POST',
    body,
  }).pipe(
    Effect.flatMap((result): Effect.Effect<ProviderWriteResult, ProviderError> => {
      const notFound =
        result.not_found.movies.length +
          result.not_found.shows.length +
          result.not_found.episodes.length >
        0;
      if (notFound) {
        return Effect.fail(
          new ProviderDecodeError({
            provider: Provider.Trakt,
            detail: `Trakt matched no items for "${item.title}" (not_found)`,
          }),
        );
      }
      if (result.added.movies + result.added.episodes > 0) {
        return Effect.succeed({ status: 'ok' } satisfies ProviderWriteResult);
      }
      // Matched, nothing unmatched, nothing added: Trakt's own policy declined
      // the play (Disable Multiple Plays) — the watch is already recorded.
      return Effect.succeed({
        status: 'skipped',
        reason: 'already in your Trakt history (multiple plays are disabled)',
      } satisfies ProviderWriteResult);
    }),
  );
}

/**
 * The `/sync/watchlist` (and `/sync/watchlist/remove`) body: ids and nothing
 * else, under the category Trakt files the item in — an anime film is a MOVIE
 * here, per routing.ts, the same `isFilm` reasoning `logToTrakt` uses. `null`
 * for a type that has no business reaching Trakt at all.
 */
function watchlistBody(item: NormalizedMediaItem, ids: TraktIds): unknown {
  if (item.type === 'MOVIE' || (item.type === 'ANIME' && item.isFilm === true)) {
    return { movies: [{ ids }] };
  }
  if (item.type === 'TV' || item.type === 'ANIME') {
    return { shows: [{ ids }] };
  }
  return null;
}

/** Add to Trakt's watchlist using the same media identity as the log adapter. */
export function addToTraktWatchlist(
  deps: TraktDeps,
  item: NormalizedMediaItem,
): Effect.Effect<ProviderWriteResult, ProviderError> {
  const ids = idsFor(item);
  if (ids == null) {
    return Effect.fail(
      new ProviderDecodeError({
        provider: Provider.Trakt,
        detail: `"${item.title}" has no trakt/tmdb/tvdb/imdb id to watchlist against`,
      }),
    );
  }

  const body = watchlistBody(item, ids);
  if (body == null) {
    return Effect.fail(
      new ProviderDecodeError({
        provider: Provider.Trakt,
        detail: `media type ${item.type} does not route to Trakt (routing.ts should have filtered it)`,
      }),
    );
  }

  return traktAuthedRequest<TraktSyncWatchlistResponse>(deps, '/sync/watchlist', {
    method: 'POST',
    body,
  }).pipe(
    Effect.flatMap((result): Effect.Effect<ProviderWriteResult, ProviderError> => {
      const notFound = result.not_found.movies.length + result.not_found.shows.length > 0;
      if (notFound) {
        return Effect.fail(
          new ProviderDecodeError({
            provider: Provider.Trakt,
            detail: `Trakt matched no items for "${item.title}" (not_found)`,
          }),
        );
      }
      if (result.added.movies + result.added.shows > 0) {
        return Effect.succeed({ status: 'ok' } satisfies ProviderWriteResult);
      }
      if (result.existing.movies + result.existing.shows > 0) {
        return Effect.succeed({
          status: 'skipped',
          reason: 'already on your watchlist',
        } satisfies ProviderWriteResult);
      }
      // Nothing added, nothing pre-existing and nothing reported unmatched:
      // Trakt accepted the request but recorded no intent, so don't claim it did.
      return Effect.fail(
        new ProviderDecodeError({
          provider: Provider.Trakt,
          detail: `Trakt added nothing for "${item.title}"`,
        }),
      );
    }),
  );
}

/** Remove a Trakt watchlist entry by its media identity. An already-absent entry is a skip. */
export function removeFromTraktWatchlist(
  deps: TraktDeps,
  item: NormalizedMediaItem,
): Effect.Effect<ProviderWriteResult, ProviderError> {
  const ids = idsFor(item);
  if (ids == null) {
    return Effect.fail(
      new ProviderDecodeError({
        provider: Provider.Trakt,
        detail: `"${item.title}" has no trakt/tmdb/tvdb/imdb id to unwatchlist against`,
      }),
    );
  }

  const body = watchlistBody(item, ids);
  if (body == null) {
    return Effect.fail(
      new ProviderDecodeError({
        provider: Provider.Trakt,
        detail: `media type ${item.type} does not route to Trakt (routing.ts should have filtered it)`,
      }),
    );
  }

  return traktAuthedRequest<TraktSyncWatchlistRemoveResponse>(deps, '/sync/watchlist/remove', {
    method: 'POST',
    body,
  }).pipe(
    Effect.flatMap((result): Effect.Effect<ProviderWriteResult, ProviderError> => {
      const notFound = result.not_found.movies.length + result.not_found.shows.length > 0;
      if (notFound) {
        return Effect.fail(
          new ProviderDecodeError({
            provider: Provider.Trakt,
            detail: `Trakt matched no items for "${item.title}" (not_found)`,
          }),
        );
      }
      if (result.deleted.movies + result.deleted.shows > 0) {
        return Effect.succeed({ status: 'ok' } satisfies ProviderWriteResult);
      }
      return Effect.succeed({
        status: 'skipped',
        reason: 'was not on your watchlist',
      } satisfies ProviderWriteResult);
    }),
  );
}

export interface TraktPlayEdit {
  /** The play's history id. */
  historyId: number;
  item: NormalizedMediaItem;
  episode?: { season: number; number: number };
  /** ISO instant the play moves to. */
  watchedAt: string;
}

const KEPT_OLD_PLAY =
  'Trakt has the play at the new date but kept the old one. Remove the old play on Trakt.';

function removePlay(deps: TraktDeps, historyId: number): Effect.Effect<void, ProviderError> {
  return traktAuthedRequest<{ not_found?: { ids?: unknown[] } }>(deps, '/sync/history/remove', {
    method: 'POST',
    body: { ids: [historyId] },
  }).pipe(
    Effect.flatMap((response) =>
      response.not_found?.ids?.includes(historyId) === true
        ? Effect.fail(new ProviderDecodeError({ provider: Provider.Trakt, detail: KEPT_OLD_PLAY }))
        : Effect.void,
    ),
  );
}

/**
 * Adds a play at the new date, then removes the old play. A partial failure is
 * a reasoned skip, not an error. With "Disable multiple plays" on, Trakt
 * refuses the add, and nothing changes.
 */
export function editTraktPlay(
  deps: TraktDeps,
  edit: TraktPlayEdit,
): Effect.Effect<ProviderWriteResult, ProviderError> {
  return Effect.gen(function* () {
    const added = yield* logToTrakt(deps, edit.item, {
      watchedAt: edit.watchedAt,
      ...(edit.episode != null ? { episode: edit.episode } : {}),
    }).pipe(
      Effect.map((result) => (result.status === 'ok' ? 'added' : 'refused')),
      Effect.catchTags({
        ProviderNetworkError: (error) =>
          error.status == null || error.status >= 500
            ? Effect.succeed('unanswered' as const)
            : Effect.fail(error),
        ProviderDecodeError: () => Effect.succeed('unanswered' as const),
      }),
    );
    if (added === 'unanswered') {
      return {
        status: 'skipped',
        reason:
          'Trakt gave no clear answer, so it may have the play at the new date. Check Trakt before you edit this log again.',
      } satisfies ProviderWriteResult;
    }
    if (added === 'refused') {
      return yield* new ProviderDecodeError({
        provider: Provider.Trakt,
        detail:
          'Trakt refused the play at the new date. Turn off "Disable multiple plays" in Trakt\'s settings, then try again. Nothing was changed.',
      });
    }
    return yield* removePlay(deps, edit.historyId).pipe(
      Effect.as<ProviderWriteResult>({ status: 'ok' }),
      Effect.catch(() =>
        Effect.succeed<ProviderWriteResult>({ status: 'skipped', reason: KEPT_OLD_PLAY }),
      ),
    );
  });
}
