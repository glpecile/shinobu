import * as Effect from 'effect/Effect';

import { ReadCancelled, type ShinobuEnv } from '@/lib/core/env';
import {
  anilistCurrentAnimeRead,
  anilistCurrentMangaRead,
  hardcoverShelvesRead,
  letterboxdWatchlistPages,
  LIBRARY_STALE_MS,
  serializdWatchlistRead,
  simklLibrary,
  traktWatchlistRead,
} from '@/lib/core/reads';
import { gather, none, settle, type Gather, type ProviderContribution } from '@/lib/core/settle';
import { HardcoverStatus } from '@/lib/providers/hardcover/reads';
import { providersForFeed } from '@/lib/providers/routing';
import { Provider, type ProviderId } from '@/lib/providers/types';

import type { WatchlistInput, WatchlistInputs } from './types';

const WATCHLIST_READ_PROVIDERS = [
  Provider.Trakt,
  Provider.AniList,
  Provider.Letterboxd,
  Provider.Serializd,
  Provider.Simkl,
  Provider.Hardcover,
] as const satisfies readonly ProviderId[];

type WatchlistReadProvider = (typeof WATCHLIST_READ_PROVIDERS)[number];

export function watchlistReadProviders(connected: readonly ProviderId[]): ProviderId[] {
  const readable: readonly ProviderId[] = WATCHLIST_READ_PROVIDERS;
  return providersForFeed(connected).filter((id) => readable.includes(id));
}

function traktInputs(env: ShinobuEnv): Effect.Effect<WatchlistInput[], unknown> {
  // `normalizeWatchlistRow` puts `listed_at` in `lastUpdated` precisely so the
  // merge can order by add-time (KTD-11); `nowIso` would make every row equal.
  return Effect.map(env.cache.getOrFetch(traktWatchlistRead(env)), (items) =>
    items.map((item) => ({ item, source: Provider.Trakt, addedAt: item.lastUpdated })),
  );
}

/**
 * Reuse shared AniList list reads. Include Current and Planning for anime, and Planning only
 * for manga, whose Current entries are on Continue Reading. These reads have no added-at timestamp.
 */
const anilistInputs = Effect.fnUntraced(function* (
  env: ShinobuEnv,
): Effect.fn.Return<WatchlistInput[], unknown> {
  const [anime, manga] = yield* Effect.all(
    [
      env.cache.getOrFetch(anilistCurrentAnimeRead(env)),
      env.cache.getOrFetch(anilistCurrentMangaRead(env)),
    ],
    { concurrency: 'unbounded' },
  );
  return [
    ...anime.filter((entry) => entry.status === 'PLANNING' || entry.status === 'CURRENT'),
    ...manga.filter((entry) => entry.status === 'PLANNING'),
  ].map((entry) => ({
    item: entry.item,
    source: Provider.AniList,
    anilistStatus: entry.status === 'CURRENT' ? 'CURRENT' : 'PLANNING',
    ...(entry.entryId != null ? { entryId: entry.entryId } : {}),
  }));
});

/** Loaded Letterboxd pages, starting at page 1. A full last page sets membership to `unread`. */
function letterboxdLeg(
  env: ShinobuEnv,
): Effect.Effect<ProviderContribution<WatchlistInput> & { unread?: boolean }> {
  const username = env.letterboxd.username ?? '';
  if (username === '') return none();
  const pages = letterboxdWatchlistPages(env, username);
  let unread = false;
  return settle(
    Provider.Letterboxd,
    Effect.map(
      env.cache.getOrFetchPages({ ...pages, staleMs: LIBRARY_STALE_MS }),
      (loaded): WatchlistInput[] => {
        const last = loaded.at(-1);
        unread = last != null && pages.hasNext(last);
        return loaded.flat().map((item) => ({ item, source: Provider.Letterboxd }));
      },
    ),
  ).pipe(Effect.map((leg) => ({ ...leg, unread })));
}

function serializdInputs(env: ShinobuEnv): Effect.Effect<WatchlistInput[], unknown> {
  const username = env.serializd.session?.username ?? null;
  const read = env.cache.getOrFetch(serializdWatchlistRead(env, username));
  return read.pipe(
    Effect.catch((error) => (error instanceof ReadCancelled ? read : Effect.fail(error))),
    Effect.map((shows) =>
      shows.map(({ item }) => ({ item, source: Provider.Serializd, addedAt: item.lastUpdated })),
    ),
  );
}

/** Simkl applies the bare status filter to every media bucket. */
function simklInputs(env: ShinobuEnv): Effect.Effect<WatchlistInput[], unknown> {
  return Effect.map(simklLibrary(env, { status: 'plantowatch' }), (library) =>
    [...library.shows, ...library.movies, ...library.anime].map((entry) => ({
      item: entry.item,
      source: Provider.Simkl,
      ...(entry.addedToWatchlistAt != null ? { addedAt: entry.addedToWatchlistAt } : {}),
      // Keep a zero history count as positive evidence for the destructive removal warning.
      simklWatchedCount: entry.item.currentProgress,
    })),
  );
}

/** Want to Read books. Read and Currently Reading books are not on the reading list. */
function hardcoverInputs(env: ShinobuEnv): Effect.Effect<WatchlistInput[], unknown> {
  return Effect.map(env.cache.getOrFetch(hardcoverShelvesRead(env)), (entries) =>
    entries
      .filter((entry) => entry.statusId === HardcoverStatus.WantToRead)
      .map((entry) => ({ item: entry.item, source: Provider.Hardcover, addedAt: entry.addedAt })),
  );
}

type WatchlistLeg = ProviderContribution<WatchlistInput> & { unread?: boolean };

function watchlistLeg(
  env: ShinobuEnv,
  provider: WatchlistReadProvider,
): Effect.Effect<WatchlistLeg> {
  switch (provider) {
    case Provider.Trakt:
      return settle(provider, traktInputs(env));
    case Provider.AniList:
      return settle(provider, anilistInputs(env));
    case Provider.Letterboxd:
      return letterboxdLeg(env);
    case Provider.Serializd:
      return settle(provider, serializdInputs(env));
    case Provider.Simkl:
      return settle(provider, simklInputs(env));
    case Provider.Hardcover:
      return settle(provider, hardcoverInputs(env));
  }
}

/** Every connected watchlist. Reads run in parallel and settle failures independently. */
export function watchlistGather(
  env: ShinobuEnv,
  connected: readonly ProviderId[],
): Gather<readonly WatchlistLeg[], WatchlistInputs> {
  const readable = watchlistReadProviders(connected);
  const providers = WATCHLIST_READ_PROVIDERS.filter((provider) => readable.includes(provider));
  return {
    legs: providers.map((provider) => watchlistLeg(env, provider)),
    merge: (legs) => ({
      inputs: legs.flatMap((leg) => leg?.inputs ?? []),
      errors: legs.flatMap((leg) => leg?.errors ?? []),
      // A pending leg or unread Letterboxd page means membership is incomplete. Failures are
      // reported through errors.
      incomplete: providers.filter(
        (_, index) => legs[index] == null || legs[index].unread === true,
      ),
    }),
    worthShowing: (partial) => partial.inputs.length > 0,
  };
}

/** The raw inputs of `computeWatchlist`, from every connected provider. */
export function watchlistInputs(
  env: ShinobuEnv,
  connected: readonly ProviderId[],
): Effect.Effect<WatchlistInputs> {
  return gather(watchlistGather(env, connected));
}

export const NO_WATCHLIST_INPUTS: WatchlistInputs = { inputs: [], errors: [], incomplete: [] };
