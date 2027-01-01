import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { serializdRoutes, type SerializdShowList } from '@/lib/http/worker-api/serializd';
import { ProviderAuthError } from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';
import type { SerializdDeps } from './deps';
import { decodeSerializdJson, serializdHttp } from './http';

const Username = Schema.String.check(Schema.isPattern(/^(?!.*\.\.)[A-Za-z0-9_.-]{1,100}$/));
export const Id = Schema.Int.check(Schema.isGreaterThan(0));
const ShowsPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      showId: Id,
      showName: Schema.String,
      seasonIds: Schema.Array(Id),
      dateAdded: Schema.String,
      bannerImage: Schema.optional(Schema.NullOr(Schema.String)),
      numSeasons: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    }),
  ),
  totalPages: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9999 })),
});

export interface SerializdWatchedShow {
  item: NormalizedMediaItem;
  watchedSeasons: number;
  totalSeasons?: number;
}

/**
 * Every page of one of the user's paged show reads. `sort_by` is mandatory:
 * without it the API answers 500.
 */
export const readShowPages = Effect.fnUntraced(function* <
  T extends { readonly totalPages: number },
>(deps: SerializdDeps, list: SerializdShowList, schema: Schema.ConstraintDecoder<T>) {
  const username = deps.session?.username;
  if (!Schema.is(Username)(username))
    return yield* new ProviderAuthError({ provider: Provider.Serializd, refreshFailed: true });
  const readPage = (page: number) =>
    serializdHttp(deps, serializdRoutes.userShows.request(username, list, page), {
      auth: true,
    }).pipe(Effect.flatMap(decodeSerializdJson(schema, `unrecognized ${list}`)));
  // Page 1 carries the page count; the rest load a few at a time instead of one by one.
  const first = yield* readPage(1);
  const rest = yield* Effect.forEach(
    Array.from({ length: Math.max(0, first.totalPages - 1) }, (_, index) => index + 2),
    readPage,
    { concurrency: 3 },
  );
  return [first, ...rest];
});

function showItem(show: (typeof ShowsPage.Type)['items'][number]): NormalizedMediaItem {
  return {
    id: `serializd-${show.showId}`,
    title: show.showName,
    coverImage: show.bannerImage ? `https://image.tmdb.org/t/p/w342${show.bannerImage}` : '',
    type: 'TV',
    // The snapshot records seasons, not an episode count.
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: show.dateAdded,
    externalIds: { tmdb: show.showId },
  };
}

/** One shared snapshot: Serializd retired per-show progress, so membership needs every page. */
export const getSerializdWatchedShows = Effect.fn('serializd.getWatchedShows')(function* (
  deps: SerializdDeps,
) {
  const pages = yield* readShowPages(deps, 'watchedpage_v2', ShowsPage);
  const items: SerializdWatchedShow[] = [];
  for (const result of pages) {
    for (const show of result.items) {
      if (show.seasonIds.length === 0) continue;
      items.push({
        watchedSeasons: new Set(show.seasonIds).size,
        totalSeasons: show.numSeasons,
        item: showItem(show),
      });
    }
  }
  return items;
});

export interface SerializdWatchlistShow {
  /** `lastUpdated` is when the show was added. */
  item: NormalizedMediaItem;
  /** The seasons on the watchlist. A removal names them. */
  seasonIds: readonly number[];
}

/** Every show on the user's watchlist, newest first. */
export const getSerializdWatchlist = Effect.fn('serializd.getWatchlist')(function* (
  deps: SerializdDeps,
) {
  const pages = yield* readShowPages(deps, 'watchlistpage_v2', ShowsPage);
  return pages.flatMap((page) =>
    page.items.map((show): SerializdWatchlistShow => ({
      item: showItem(show),
      seasonIds: show.seasonIds,
    })),
  );
});
