import * as Effect from 'effect/Effect';

import type { ProviderWriteResult } from '@/lib/providers/types';
import {
  ProviderAuthError,
  ProviderDecodeError,
  ProviderNetworkError,
  type ProviderError,
} from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';
import type { LetterboxdDeps } from './deps';
import { receiptFailure } from './http';
import { filmPathFor, scriptFailure } from './writes';

const provider = Provider.Letterboxd;

/** Letterboxd sets watchlist membership explicitly. Unknown receipts leave the UI unchanged. */
function setLetterboxdWatchlist(
  deps: LetterboxdDeps,
  item: NormalizedMediaItem,
  inWatchlist: boolean,
): Effect.Effect<ProviderWriteResult, ProviderError> {
  const session = deps.session;
  const userscriptFetch = deps.userscriptWatchlistFetch;
  const watchlistWebFetch = userscriptFetch ?? deps.watchlistWebFetch;
  if (
    watchlistWebFetch == null ||
    (userscriptFetch == null && (session == null || session.cookie === ''))
  ) {
    return Effect.fail(new ProviderAuthError({ provider, refreshFailed: true }));
  }

  const isMovie = item.type === 'MOVIE' || (item.type === 'ANIME' && item.isFilm === true);
  if (!isMovie) {
    return Effect.fail(
      new ProviderDecodeError({
        provider,
        detail: `media type ${item.type} does not route to Letterboxd (routing.ts should have filtered it)`,
      }),
    );
  }

  const filmPath = filmPathFor(item);
  if (filmPath == null) {
    return Effect.fail(
      new ProviderDecodeError({
        provider,
        detail: `"${item.title}" has no Letterboxd slug or tmdb id to resolve a film id`,
      }),
    );
  }

  return Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => watchlistWebFetch({ filmPath, inWatchlist }),
      catch: (cause) => new ProviderNetworkError({ provider, cause }),
    });
    const failure = receiptFailure(response, {
      script: (marker) => scriptFailure(marker, filmPath),
      rejected: () =>
        new ProviderDecodeError({
          provider,
          detail: `Letterboxd responded ${response.status} setting the watchlist state`,
        }),
    });
    if (failure != null) return yield* failure;
    return { status: 'ok' } as const;
  });
}

export function addToLetterboxdWatchlist(
  deps: LetterboxdDeps,
  item: NormalizedMediaItem,
): Effect.Effect<ProviderWriteResult, ProviderError> {
  return setLetterboxdWatchlist(deps, item, true);
}

/** The remove verb — `useUnwatchlistMedia`'s fan-out target. Removing an
 * already-absent film is a 204 no-op, which is what makes the remove safe even
 * when the paginated scrape read only part of the list. */
export function removeFromLetterboxdWatchlist(
  deps: LetterboxdDeps,
  item: NormalizedMediaItem,
): Effect.Effect<ProviderWriteResult, ProviderError> {
  return setLetterboxdWatchlist(deps, item, false);
}
