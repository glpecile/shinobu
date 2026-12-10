import {
  isCancelledError,
  useQuery,
  type FetchQueryOptions,
  type QueryClient,
} from '@tanstack/react-query';
import * as Effect from 'effect/Effect';
import { useSyncExternalStore } from 'react';

import { httpFetch } from '@/lib/http/client';
import { ProviderNetworkError, ProviderRateLimitError } from '@/lib/providers/errors';
import { getEpisodeSchedule } from '@/lib/providers/anilist/episodes';
import {
  fetchAniZipEpisodeMap,
  aniZipTmdbKind,
  fetchAniZipIds,
  type AniZipEpisodeMapping,
  type AniZipIds,
  type AniZipLookup,
} from '@/lib/providers/mapping/anizip';
import {
  getSeriesNeighbours,
  searchAnimeFilms,
  searchMedia as searchAniList,
} from '@/lib/providers/anilist/reads';
import {
  pickAniListMatch,
  pickAnimeFilmMatch,
  pickAnimeTmdbMatch,
  pickMovieMatch,
} from '@/lib/providers/pick-movie-match';
import { parseSimklItemId } from '@/lib/providers/simkl/normalize';
import type { SeasonLayout } from '@/lib/providers/mapping/season-layout';
import { watchedKeysInLayout } from '@/lib/providers/mapping/season-layout';
import {
  getSimklItem,
  lookupByExternalId as lookupSimklByExternalId,
  type SimklLookupParams,
} from '@/lib/providers/simkl/reads';
import {
  findByImdbId,
  findByTvdbId,
  getTvSeasonLayout,
  searchMovie,
  searchTitles,
} from '@/lib/providers/tmdb/reads';
import { getShowSeasonLayout, lookupByExternalId, searchMedia } from '@/lib/providers/trakt/reads';
import { Provider } from '@/lib/providers/types';
import { getClientIdForProvider } from '@/state/session/provider-config';
import { hasBuilderTmdbToken, tmdbToken } from '@/state/session/tmdb-token';
import { onSessionChange } from '@/state/session/tokens';
import { usableProviderIds } from '@/state/session/trakt-migration';
import type { NormalizedMediaItem } from '@/types/media';

import { anilistDeps, useAniListEntryStateQuery } from './anilist';
import { simklDeps } from './simkl';
import { tmdbDeps } from './tmdb';
import { traktDeps } from './trakt';

/** Trakt lookups require a configured BYO client id. */
function traktHasCredentials(): boolean {
  return getClientIdForProvider(Provider.Trakt) !== '';
}

/**
 * Key each mapping by the source that can answer it. A change in credentials can change the
 * answer.
 */
type IdentityLookupVia = typeof Provider.Trakt | typeof Provider.Simkl | 'none';

function identityLookupVia(): IdentityLookupVia {
  if (traktHasCredentials()) return Provider.Trakt;
  return simklVia();
}

/** AUTH V2 refuses `/search/id` without a user token, so only a usable Simkl session asks. */
type SimklVia = typeof Provider.Simkl | 'none';

function simklVia(): SimklVia {
  return usableProviderIds().includes(Provider.Simkl) ? Provider.Simkl : 'none';
}

type MovieSearchVia = typeof Provider.Trakt | 'tmdb' | 'none';

function movieSearchVia(): MovieSearchVia {
  if (traktHasCredentials()) return Provider.Trakt;
  return tmdbToken() === '' ? 'none' : 'tmdb';
}

/** TMDB-only lookups still vary: the BYO token can be saved mid-session. */
type TmdbVia = 'tmdb' | 'none';

function tmdbVia(): TmdbVia {
  return tmdbToken() === '' ? 'none' : 'tmdb';
}

type SeasonLayoutVia = 'tmdb+trakt' | 'tmdb' | typeof Provider.Trakt | 'none';

function seasonLayoutVia(): SeasonLayoutVia {
  const tmdb = tmdbToken() !== '';
  const trakt = traktHasCredentials();
  if (tmdb && trakt) return 'tmdb+trakt';
  if (tmdb) return 'tmdb';
  if (trakt) return Provider.Trakt;
  return 'none';
}

/**
 * Render-path `via` reads subscribe to the session store: credentials and the
 * TMDB token live in the same MMKV file (`state/session/tokens.ts`), so saving
 * either re-renders the hooks below with the new key — an already-mounted
 * details screen refetches instead of waiting for a remount. Server snapshots
 * never touch MMKV:
 * post-detachment there are no builder Trakt credentials (plan 0034 R12), so
 * only the builder TMDB token can be known during SSR.
 */
function useIdentityLookupVia(): IdentityLookupVia {
  return useSyncExternalStore(onSessionChange, identityLookupVia, () => Provider.Simkl);
}

function useSimklVia(): SimklVia {
  return useSyncExternalStore(onSessionChange, simklVia, () => Provider.Simkl);
}

function useMovieSearchVia(): MovieSearchVia {
  return useSyncExternalStore(onSessionChange, movieSearchVia, () =>
    hasBuilderTmdbToken() ? 'tmdb' : 'none',
  );
}

/**
 * Cross-provider identity lookups (plan 0011 decisions 5–6): ani.zip bridges
 * AniList ↔ TVDB/TMDB/IMDB, and Trakt `/search` turns foreign ids or a
 * title+year into a full catalogue record. Every lookup is cached forever
 * (mappings don't churn) — per answering source: session-dependent lookups
 * carry a `via` key segment (below) so connecting a provider mid-session is a
 * cache miss, not a stale lesser-shaped record — and degrades to `null` on a
 * miss. Shared by the log
 * fan-out (features/log-media/enrich.ts) and the details screen's metadata
 * enrichment — both hit the same cache entries.
 */

export const mappingQueryKeys = {
  anizip: (lookup: AniZipLookup) => ['mapping', 'anizip', lookup] as const,
  anizipEpisodes: (anilistId: number) => ['mapping', 'anilist-episodes', anilistId] as const,
  seasonLayout: (tmdbId: number | null, traktId: number | null, via: SeasonLayoutVia) =>
    ['mapping', 'season-layout', tmdbId, traktId, via] as const,
  traktLookup: (source: string, id: number | string, kind: string, via: IdentityLookupVia) =>
    ['mapping', 'trakt-lookup', source, id, kind, via] as const,
  traktSearch: (title: string, year: number | undefined, via: MovieSearchVia) =>
    ['mapping', 'trakt-search', title, year ?? 'any', via] as const,
  tmdbFind: (tvdbId: number, via: TmdbVia) => ['mapping', 'tmdb-find', tvdbId, via] as const,
  tmdbImdbFind: (imdbId: string, via: TmdbVia) =>
    ['mapping', 'tmdb-imdb-find', imdbId, via] as const,
  tmdbMovieSearch: (title: string, year: number | undefined, via: TmdbVia) =>
    ['mapping', 'tmdb-movie-search', title, year ?? 'any', via] as const,
  tmdbAnimeSearch: (anilistId: number, via: TmdbVia) =>
    ['mapping', 'tmdb-anime-search', anilistId, via] as const,
  simklLookup: (params: SimklLookupParams, via: SimklVia) =>
    ['mapping', 'simkl-lookup', params, via] as const,
  simklItem: (simklId: number) => ['mapping', 'simkl-item', simklId] as const,
  anilistFilmSearch: (title: string, year: number | undefined) =>
    ['mapping', 'anilist-film-search', title, year ?? 'any'] as const,
  anilistTitleSearch: (type: string, title: string, year: number | undefined) =>
    ['mapping', 'anilist-title-search', type, title, year ?? 'any'] as const,
  anilistNeighbours: (anilistId: number) => ['mapping', 'anilist-neighbours', anilistId] as const,
};

const FOREVER = {
  staleTime: Number.POSITIVE_INFINITY,
  gcTime: Number.POSITIVE_INFINITY,
};

// ani.zip maps a new release within days; a day matches the persisted snapshot's age.
const UNMAPPED_STALE_MS = 24 * 60 * 60_000;

/**
 * Resolves null on failure without caching it, so the next call retries, or
 * the stale record it had. No query retries: callers await these in sequence.
 * An AniList-keyed answer with no TVDB or TMDB id is a new release ani.zip
 * has not mapped yet, so it goes stale; every other answer never churns.
 */
export function cachedAniZipIds(queryClient: QueryClient, lookup: AniZipLookup) {
  return queryClient
    .fetchQuery({
      queryKey: mappingQueryKeys.anizip(lookup),
      queryFn: () => fetchAniZipIds(httpFetch, lookup),
      ...FOREVER,
      staleTime: ({ state }) =>
        'anilistId' in lookup && state.data?.tvdb == null && state.data?.tmdb == null
          ? UNMAPPED_STALE_MS
          : Number.POSITIVE_INFINITY,
      retry: false,
    })
    .catch(
      () => queryClient.getQueryData<AniZipIds | null>(mappingQueryKeys.anizip(lookup)) ?? null,
    );
}

/** Whether a TMDB-keyed title is animated, the gate on every AniList lookup for one. */
function isAnimated(item: NormalizedMediaItem): boolean {
  return (
    (item.type === 'MOVIE' || item.type === 'TV') &&
    item.genres?.some((genre) => /anim/i.test(genre)) === true
  );
}

function aniListByTitleQuery(item: NormalizedMediaItem) {
  return {
    queryKey: mappingQueryKeys.anilistTitleSearch(item.type, item.title, item.year),
    queryFn: ({ signal }: { signal: AbortSignal }): Promise<number | null> =>
      Effect.runPromise(searchAniList(anilistDeps(), { query: item.title }), { signal })
        .then((results) => pickAniListMatch(results, item)?.externalIds.anilist ?? null)
        .catch((error) => mappingMiss(error, signal)),
    ...FOREVER,
  };
}

/**
 * The AniList id of an animated TMDB title that ani.zip doesn't map, by title
 * and year (`pickAniListMatch`). Forever-cached, misses included, so a title
 * costs one AniList request ever. Null without a year or the Animation genre.
 */
export function cachedAniListIdByTitle(
  queryClient: QueryClient,
  item: NormalizedMediaItem,
): Promise<number | null> {
  if (item.year == null || item.title === '' || !isAnimated(item)) return Promise.resolve(null);
  return queryClient.fetchQuery(aniListByTitleQuery(item)).catch(nullUnlessCancelled);
}

/**
 * A TMDB-keyed anime's AniList id, for the details variants row and the
 * discussion lookup: ani.zip first, then a title match when ani.zip has none.
 * Only for an animated title: ani.zip documents run to ~1 MB, and every
 * live-action show would spend a request on a guaranteed miss. TMDB's movie
 * and TV ids share a number space, so the kind comes from `aniZipTmdbKind`.
 */
export function useAniListIdByTmdbQuery(item: NormalizedMediaItem) {
  const { tmdb, anilist } = item.externalIds;
  const lookup = { tmdbId: tmdb ?? 0 };
  const isMovie = item.type === 'MOVIE';
  const enabled = tmdb != null && anilist == null && isAnimated(item);
  const mapped = useQuery({
    queryKey: mappingQueryKeys.anizip(lookup),
    queryFn: () => fetchAniZipIds(httpFetch, lookup),
    ...FOREVER,
    enabled,
    select: (ids) =>
      ids?.anilist != null && aniZipTmdbKind(ids) === (isMovie ? 'movie' : 'tv')
        ? ids.anilist
        : null,
  });
  // `null` only once ani.zip has answered without a usable id.
  const byTitle = useQuery({
    ...aniListByTitleQuery(item),
    enabled: enabled && mapped.data === null && item.year != null && item.title !== '',
  });
  return {
    data: mapped.data ?? byTitle.data,
    isLoading: mapped.isLoading || byTitle.isLoading,
  };
}

/**
 * Spaces the bundled client id's lookup GETs to 8/s, under Simkl's 10 GET/s,
 * since a cold diary page can ask for many at once. Cache hits skip it: it
 * runs in the query functions only. Each wait starts once the previous GET
 * leaves, so timers held up by a JS pause can't release a burst, and a query
 * cancelled while it waits sends nothing.
 */
let simklQueue: Promise<unknown> = Promise.resolve();
function simklSlot(signal: AbortSignal): Promise<void> {
  const turn = simklQueue.then(() => signal.throwIfAborted());
  simklQueue = turn.then(
    () => new Promise((resolve) => setTimeout(resolve, 125)),
    () => undefined,
  );
  return turn;
}

function simklLookupQuery(params: SimklLookupParams, via: SimklVia) {
  return {
    queryKey: mappingQueryKeys.simklLookup(params, via),
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      if (via === 'none') return null;
      await simklSlot(signal);
      const results = await Effect.runPromise(lookupSimklByExternalId(simklDeps(), params), {
        signal,
      });
      return results[0] ?? null;
    },
    ...FOREVER,
  };
}

/**
 * The Simkl record behind a foreign id: the details variants row discovers an
 * item's Simkl page with it. Null without a usable Simkl session, which
 * `/search/id` needs. `null` params disable it.
 */
export function useSimklLookupQuery(params: SimklLookupParams | null) {
  return useQuery({
    ...simklLookupQuery(params ?? {}, useSimklVia()),
    enabled: params != null,
  });
}

/**
 * The lookup params that name `item` to Simkl: its own id needs nothing, a
 * tracker-keyed anime goes by AniList/MAL, and the rest by TMDB (whose movie
 * and TV ids collide, hence `type`). `null` when nothing identifies it.
 */
export function simklLookupParamsFor(
  item: Pick<NormalizedMediaItem, 'type' | 'isFilm' | 'externalIds'>,
): SimklLookupParams | null {
  const { simkl, anilist, mal, tmdb } = item.externalIds;
  if (simkl != null) return null;
  if (item.type === 'MANGA') return null;
  if (anilist != null) return { anilist };
  if (mal != null) return { mal };
  if (tmdb != null) {
    return { tmdb, type: item.type === 'MOVIE' || item.isFilm === true ? 'movie' : 'show' };
  }
  return null;
}

/**
 * Not `FOREVER`, unlike every other mapping here: the episode table is the one
 * ani.zip read whose *content* changes — a just-aired episode lands in the
 * dataset hours after it airs, and a forever-cached miss would keep skipping
 * Trakt/Serializd for the rest of the session (plan 0027 KTD4). One flat window
 * for hits and misses alike self-heals that lag on the next log action.
 */
const EPISODE_MAP_STALE_MS = 60 * 60_000;

const scheduleErrors = new WeakSet<object>();

function episodeMapQuery(anilistId: number) {
  return {
    queryKey: mappingQueryKeys.anizipEpisodes(anilistId),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchAniZipEpisodeMap(httpFetch, { anilistId }, () =>
        Effect.runPromise(getEpisodeSchedule(anilistDeps(), anilistId), { signal }).catch(
          (error: unknown) => {
            if (signal.aborted) throw error;
            if (isTransientLookupFailure(error)) {
              if (error instanceof Error) scheduleErrors.add(error);
              throw error;
            }
            return null;
          },
        ),
      ),
    staleTime: EPISODE_MAP_STALE_MS,
    // Match gcTime to the window: the default 5 min would evict the decode of a
    // ~1 MB document long before it goes stale, re-downloading it per log.
    gcTime: EPISODE_MAP_STALE_MS,
  };
}

/**
 * Entry-to-canonical mapping for writes. Restrict the roughly 1 MB episode table to callers
 * that need episode placement.
 */
export function cachedAniZipEpisodeMap(
  queryClient: QueryClient,
  anilistId: number,
): Promise<AniZipEpisodeMapping> {
  return queryClient.fetchQuery(episodeMapQuery(anilistId)).catch((error: unknown) => {
    if (isCancelledError(error)) throw error;
    if (error instanceof Error && scheduleErrors.has(error)) return 'unverified';
    return null;
  });
}

/**
 * R8's display half: the anime seasons accordion header shows the entry's true
 * canonical season ("Season 2") instead of the synthesized "Season 1". Shares
 * its cache entry with `cachedAniZipEpisodeMap`, so mounting it on the details
 * screen also warms the log path. Never mount this on a list/feed row.
 */
export function useAniZipEpisodeMapQuery(anilistId: number | undefined) {
  return useQuery({
    ...episodeMapQuery(anilistId ?? -1),
    enabled: anilistId != null,
    select: (mapping) => (mapping === 'unverified' ? null : mapping),
  });
}

/**
 * A lookup's catch: a definitive answer (auth, decode, 4xx) caches as a miss;
 * a rate limit, 5xx or network failure rethrows so nothing is cached and the
 * next caller retries. Wrappers below turn the rejection into `null`.
 */
function mappingMiss(error: unknown, signal: AbortSignal): null {
  if (signal.aborted || isTransientLookupFailure(error)) throw error;
  return null;
}

function isTransientLookupFailure(error: unknown): boolean {
  return (
    error instanceof ProviderRateLimitError ||
    (error instanceof ProviderNetworkError && (error.status == null || error.status >= 500))
  );
}

/** Every exported `cached*` wrapper's catch: callers get `null` for any failure but a cancel. */
function nullUnlessCancelled(error: unknown): null {
  if (isCancelledError(error)) throw error;
  return null;
}

/**
 * How the trackers themselves carve this show into seasons — the arbiter the
 * anime log fan-out places an ani.zip row against (plan 0027;
 * `lib/providers/mapping/season-layout.ts` explains why TVDB's seasons aren't
 * enough). TMDB first: no user session needed, and Serializd's season ids
 * *are* TMDB's seasons. Trakt is the fallback for a build with no TMDB token —
 * a public catalogue call, so it works before Trakt is even connected. Live
 * probes found the two agreeing on every sampled show, so whichever answers
 * serves both write targets.
 *
 * Cached like the episode map rather than forever: a currently-airing season
 * gains episodes, and a show TMDB hasn't split yet may get split later.
 * `null` when neither source can answer → the log skips with a reason.
 */
function seasonLayoutQueryOptions(tmdbId: number | undefined, traktId: number | undefined) {
  const via = seasonLayoutVia();
  return {
    queryKey: mappingQueryKeys.seasonLayout(tmdbId ?? null, traktId ?? null, via),
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<SeasonLayout | null> => {
      let transientFailure: unknown;
      const miss = (error: unknown): null => {
        if (signal.aborted) throw error;
        if (isTransientLookupFailure(error)) transientFailure = error;
        return null;
      };
      if (tmdbId != null) {
        const layout = await Effect.runPromise(getTvSeasonLayout(tmdbDeps(), { tmdbId }), {
          signal,
        }).catch(miss);
        // An empty array means TMDB answered but knows no seasons — fall
        // through to Trakt rather than treating "no data" as an answer.
        if (layout != null && layout.length > 0) return layout;
      }
      // Trakt season layout needs a BYO client id. TMDB can supply the layout with a
      // configured read token.
      if (traktId != null && (via === 'tmdb+trakt' || via === Provider.Trakt)) {
        const layout = await Effect.runPromise(getShowSeasonLayout(traktDeps(), { traktId }), {
          signal,
        }).catch(miss);
        if (layout != null && layout.length > 0) return layout;
      }
      if (transientFailure != null) throw transientFailure;
      return null;
    },
    staleTime: EPISODE_MAP_STALE_MS,
    gcTime: EPISODE_MAP_STALE_MS,
  };
}

export function cachedSeasonLayout(
  queryClient: QueryClient,
  ids: { tmdb?: number; trakt?: number },
): Promise<SeasonLayout | null> {
  const tmdbId = ids.tmdb;
  const traktId = ids.trakt;
  if (tmdbId == null && traktId == null) return Promise.resolve(null);
  return queryClient
    .fetchQuery(seasonLayoutQueryOptions(tmdbId, traktId))
    .catch(nullUnlessCancelled);
}

/**
 * The same layout as a hook, for the anime accordion: it places each row's
 * ani.zip mapping on the tracker's numbering *before* a tap, so the episode
 * screen and sheet open on the season/episode TMDB actually has. Shares the
 * cache entry with the fan-out's `cachedSeasonLayout`.
 */
export function useSeasonLayoutQuery(ids: {
  tmdb?: number | undefined;
  trakt?: number | undefined;
}) {
  return useQuery({
    ...seasonLayoutQueryOptions(ids.tmdb, ids.trakt),
    enabled: ids.tmdb != null || ids.trakt != null,
  });
}

/** Share anime progress in canonical coordinates; wait for placement before treating any row as unwatched. */
export function useAniListEpisodeWatchedQuery(params: {
  item: NormalizedMediaItem;
  enabled: boolean;
}) {
  const { item, enabled } = params;
  const mediaId = enabled ? item.externalIds.anilist : undefined;
  const entry = useAniListEntryStateQuery({ mediaId, enabled });
  const episodes = useAniZipEpisodeMapQuery(mediaId);
  const layout = useSeasonLayoutQuery(mediaId == null ? {} : item.externalIds);
  // Only an ANIME item carries entry-relative progress. TV's count covers
  // the whole show and cannot stand in for a single AniList cour.
  const anilistProgress = entry.data?.entry?.progress;
  const progress = anilistProgress ?? (item.type === 'ANIME' ? item.currentProgress : 0);
  return {
    ...entry,
    isLoading: entry.isLoading || episodes.isLoading || layout.isLoading,
    data: watchedKeysInLayout(
      layout.data,
      episodes.data,
      enabled ? progress : 0,
      anilistProgress == null && parseSimklItemId(item.id) != null,
    ),
  };
}

/**
 * A foreign id (TVDB/TMDB/IMDB) → a full catalogue record, Trakt-shaped when
 * Trakt has credentials, else Simkl's `/search/id` (plan 0034 KTD-8). Shared
 * by `cachedTraktLookup` (below) and `useTraktIdentityQuery` — one gate, not
 * two copies that could disagree about when Trakt is usable.
 *
 * `enrich.ts`'s anime→Trakt-id bridge only ever calls `cachedTraktLookup`
 * while `connected.includes('trakt')` is true, which (session model) only
 * holds when credentials exist, so that call site keeps getting a genuine
 * Trakt id; `useTraktIdentityQuery` is unconditional and is exactly what this
 * gate protects — without it, a non-BYO build post-detachment would silently
 * resolve to `null` forever instead of Simkl's still-useful
 * tmdb/imdb/mal/simkl id bag.
 */
function identityLookupQuery(
  via: IdentityLookupVia,
  params: {
    source: 'tvdb' | 'tmdb' | 'imdb';
    id: number | string;
    kind: 'movie' | 'show';
  },
): FetchQueryOptions<NormalizedMediaItem | null> {
  if (via === 'none') {
    return {
      queryKey: mappingQueryKeys.traktLookup(params.source, params.id, params.kind, via),
      queryFn: async () => null,
      ...FOREVER,
    };
  }
  if (via === Provider.Trakt) {
    return {
      queryKey: mappingQueryKeys.traktLookup(params.source, params.id, params.kind, via),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        Effect.runPromise(lookupByExternalId(traktDeps(), params), { signal }).catch((error) =>
          mappingMiss(error, signal),
        ),
      ...FOREVER,
    };
  }
  return simklLookupQuery(
    {
      type: params.kind,
      ...(params.source === 'tvdb' ? { tvdb: Number(params.id) } : {}),
      ...(params.source === 'tmdb' ? { tmdb: Number(params.id) } : {}),
      ...(params.source === 'imdb' ? { imdb: String(params.id) } : {}),
    },
    Provider.Simkl,
  );
}

export function cachedTraktLookup(
  queryClient: QueryClient,
  params: {
    source: 'tvdb' | 'tmdb' | 'imdb';
    id: number | string;
    kind: 'movie' | 'show';
  },
) {
  return queryClient
    .fetchQuery(identityLookupQuery(identityLookupVia(), params))
    .catch(nullUnlessCancelled);
}

/**
 * Resolve a movie's full catalogue record (metadata + cross-ids) from its
 * title+year — the bridge for items whose origin provider carries no cross-id
 * at all (a Letterboxd watchlist film is just a slug + title + year). Trakt
 * text search when Trakt has credentials (unchanged); TMDB `/search/movie`
 * otherwise (plan 0034 KTD-8 — Simkl's reads surface has no title search, so
 * TMDB is the actual substitute here, not a fallback of convenience). Which
 * result counts as *the* film is always `pickMovieMatch`'s year-gated call —
 * never the raw top hit.
 * A miss, or no
 * usable source at all, resolves to `null`.
 */
function movieSearchQuery(title: string, year: number | undefined, via: MovieSearchVia) {
  return {
    queryKey: mappingQueryKeys.traktSearch(title, year, via),
    queryFn: ({ signal }: { signal: AbortSignal }): Promise<NormalizedMediaItem | null> => {
      if (via === Provider.Trakt) {
        // limit 10, not 5: an upcoming film can rank below a popular classic
        // sharing its title, and the year gate needs it in the result set.
        return Effect.runPromise(searchMedia(traktDeps(), { query: title, limit: 10 }), { signal })
          .then((results) => pickMovieMatch(results, year, title))
          .catch((error) => mappingMiss(error, signal));
      }
      if (via === 'none') return Promise.resolve(null);
      return Effect.runPromise(searchMovie(tmdbDeps(), { query: title, year }), { signal })
        .then((results) => pickMovieMatch(results, year, title))
        .catch((error) => mappingMiss(error, signal));
    },
    ...FOREVER,
  };
}

/**
 * TVDB id → TMDB tv id via TMDB `/find` — how a TV anime (ani.zip maps those
 * to TVDB, not TMDB) acquires the id the TMDB-first detail read needs.
 * Forever-cached like every mapping; null on a miss or without a TMDB token.
 */
export function cachedTmdbTvIdByTvdb(
  queryClient: QueryClient,
  tvdbId: number,
): Promise<number | null> {
  return queryClient
    .fetchQuery({
      queryKey: mappingQueryKeys.tmdbFind(tvdbId, tmdbVia()),
      queryFn: ({ signal }): Promise<number | null> =>
        Effect.runPromise(findByTvdbId(tmdbDeps(), { tvdbId }), { signal }).catch((error) =>
          mappingMiss(error, signal),
        ),
      ...FOREVER,
    })
    .catch(nullUnlessCancelled);
}

export function cachedTraktTextSearch(
  queryClient: QueryClient,
  title: string,
  year: number | undefined,
) {
  return queryClient
    .fetchQuery(movieSearchQuery(title, year, movieSearchVia()))
    .catch(nullUnlessCancelled);
}

/**
 * Title+year → TMDB movie id via TMDB `/search/movie` — the tracker-free way a
 * Letterboxd-only film (slug + title + year, no Trakt to text-search) acquires
 * the id the TMDB-first detail read needs. `pickMovieMatch`'s year gate rejects
 * a same-title different-year film rather than serving wrong metadata. Forever-
 * cached like every mapping; null on a miss (or without a TMDB token).
 */
export function cachedTmdbMovieIdByTitle(
  queryClient: QueryClient,
  params: { title: string; year: number | undefined },
): Promise<number | null> {
  return queryClient
    .fetchQuery({
      queryKey: mappingQueryKeys.tmdbMovieSearch(params.title, params.year, tmdbVia()),
      queryFn: ({ signal }): Promise<number | null> =>
        searchTmdbMovieId(params, signal).catch((error) => mappingMiss(error, signal)),
      ...FOREVER,
    })
    .catch(nullUnlessCancelled);
}

/**
 * The TMDB record of an AniList anime that ani.zip doesn't map, by title and
 * year (`pickAnimeTmdbMatch`). `isFilm` says TMDB filed it as a movie.
 * Forever-cached, misses included, like the other title lookups here.
 */
export function cachedTmdbAnimeMatch(
  queryClient: QueryClient,
  item: NormalizedMediaItem,
): Promise<{ tmdbId: number; isFilm: boolean } | null> {
  const anilistId = item.externalIds.anilist;
  if (anilistId == null || tmdbToken() === '') return Promise.resolve(null);
  const query = (item.titles?.english ?? item.title).replace(/\s*\(\d{4}\)$/, '');
  return queryClient
    .fetchQuery({
      queryKey: mappingQueryKeys.tmdbAnimeSearch(anilistId, tmdbVia()),
      queryFn: ({ signal }) =>
        Effect.runPromise(searchTitles(tmdbDeps(), { query }), { signal })
          .then((results) => {
            const match = pickAnimeTmdbMatch(results, item);
            const tmdbId = match?.externalIds.tmdb;
            return tmdbId == null ? null : { tmdbId, isFilm: match?.type === 'MOVIE' };
          })
          .catch((error) => mappingMiss(error, signal)),
      ...FOREVER,
    })
    .catch(nullUnlessCancelled);
}

/**
 * `primary_release_year` is a recall fix — TMDB ranks by popularity, so a
 * brand-new film sharing its title with a classic falls off page 1 and the
 * year gate never sees it (Labyrinth 2025, Motor City 2025). But it filters
 * *exactly*, which would also delete `pickMovieMatch`'s ±1 festival-vs-wide-
 * release tolerance — so a miss retries unfiltered and re-runs the same gate.
 * The second request only ever fires on a miss.
 */
async function searchTmdbMovieId(
  params: { title: string; year: number | undefined },
  signal: AbortSignal,
): Promise<number | null> {
  const gated = await Effect.runPromise(
    searchMovie(tmdbDeps(), { query: params.title, year: params.year }),
    { signal },
  ).then((results) => pickMovieMatch(results, params.year, params.title));
  if (gated != null || params.year == null) {
    return gated?.externalIds.tmdb ?? null;
  }
  return Effect.runPromise(searchMovie(tmdbDeps(), { query: params.title }), { signal }).then(
    (results) => pickMovieMatch(results, params.year, params.title)?.externalIds.tmdb ?? null,
  );
}

/**
 * Title+year → AniList id for an anime *film* (plan 0024 KTD3). ani.zip's
 * `themoviedb_id` index is TV-oriented, so a TMDB/Trakt-first anime film
 * (ChaO, 2025) reverse-maps to nothing and the log fan-out silently drops
 * AniList. This is the miss-path fallback, never the first attempt: ani.zip
 * runs first and this only fires when it comes back empty.
 *
 * Forever-cached **including the miss** — a `null` here means "AniList has no
 * film under that title+year", which won't change, and re-asking would spend
 * the 30 req/min budget on
 * every ordinary movie the user logs.
 */
export function cachedAniListFilmId(
  queryClient: QueryClient,
  params: { title: string; year: number | undefined },
): Promise<number | null> {
  return queryClient
    .fetchQuery({
      queryKey: mappingQueryKeys.anilistFilmSearch(params.title, params.year),
      queryFn: ({ signal }): Promise<number | null> =>
        Effect.runPromise(searchAnimeFilms(anilistDeps(), { query: params.title }), { signal })
          .then(
            (results) =>
              pickAnimeFilmMatch(results, params.year, params.title)?.externalIds.anilist ?? null,
          )
          .catch((error) => mappingMiss(error, signal)),
      ...FOREVER,
    })
    .catch(nullUnlessCancelled);
}

function cachedAniListNeighbours(queryClient: QueryClient, anilistId: number) {
  return queryClient.fetchQuery({
    queryKey: mappingQueryKeys.anilistNeighbours(anilistId),
    queryFn: ({ signal }) =>
      Effect.runPromise(getSeriesNeighbours(anilistDeps(), { mediaId: anilistId }), {
        signal,
      }).catch((error) => mappingMiss(error, signal)),
    // Not forever: a miss can be AniList's rate limit, not an answer.
    staleTime: EPISODE_MAP_STALE_MS,
    gcTime: EPISODE_MAP_STALE_MS,
  });
}

/**
 * The ids Simkl links to the anime that `params` names, or null when Simkl has
 * no anime record for it or there is no usable Simkl session. ani.zip lags a
 * new release by days, and Simkl often has its TVDB, TMDB and AniList ids
 * already. Write actions only.
 */
export async function cachedSimklAnimeIds(
  queryClient: QueryClient,
  params: SimklLookupParams,
): Promise<NormalizedMediaItem['externalIds'] | null> {
  const via = simklVia();
  if (via === 'none') return null;
  // Not forever here: a premiere-day miss must not outlive Simkl linking the show.
  const match = await queryClient
    .fetchQuery({ ...simklLookupQuery(params, via), staleTime: EPISODE_MAP_STALE_MS })
    .catch(nullUnlessCancelled);
  const simklId = match?.type === 'ANIME' ? match.externalIds.simkl : undefined;
  if (simklId == null) return null;
  const item = await queryClient.fetchQuery(simklItemQuery(simklId)).catch(nullUnlessCancelled);
  return item?.externalIds ?? null;
}

function simklItemQuery(simklId: number) {
  return {
    queryKey: mappingQueryKeys.simklItem(simklId),
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      await simklSlot(signal);
      return Effect.runPromise(getSimklItem(simklDeps(), { simklId }), { signal });
    },
    // Simkl fills a new release's ids in over its first days.
    staleTime: EPISODE_MAP_STALE_MS,
    gcTime: EPISODE_MAP_STALE_MS,
  };
}

/**
 * A Simkl record with every id it links, from Simkl's public catalog: a cold
 * `/details/simkl-<id>` resolves through it with or without a Simkl session.
 * `null` disables it.
 */
export function useSimklItemQuery(simklId: number | null) {
  return useQuery({ ...simklItemQuery(simklId ?? 0), enabled: simklId != null });
}

/**
 * The TMDB movie or show behind an IMDb title id: a cold `/details/imdb-<id>`
 * resolves through it. Null on a miss or without a TMDB token. `null`
 * disables it.
 */
export function useTmdbByImdbQuery(imdbId: string | null) {
  const via = useSyncExternalStore(onSessionChange, tmdbVia, () =>
    hasBuilderTmdbToken() ? 'tmdb' : 'none',
  );
  return useQuery({
    queryKey: mappingQueryKeys.tmdbImdbFind(imdbId ?? '', via),
    queryFn: ({ signal }) =>
      via === 'none'
        ? null
        : Effect.runPromise(findByImdbId(tmdbDeps(), { imdbId: imdbId ?? '' }), {
            signal,
          }).catch((error) => mappingMiss(error, signal)),
    enabled: imdbId != null,
    ...FOREVER,
  });
}

/**
 * A split-cour sequel's prequel, for continuing its ani.zip table when ani.zip
 * hasn't mapped the sequel yet. `'none'` means AniList lists no anime prequel;
 * null means unknown. Write actions only.
 */
export async function cachedAniListPrequel(
  queryClient: QueryClient,
  anilistId: number,
): Promise<{ id: number; episodes: number } | 'none' | null> {
  const neighbours = await cachedAniListNeighbours(queryClient, anilistId).catch(
    nullUnlessCancelled,
  );
  return neighbours?.prequel ?? null;
}

export async function cachedAniListLaterCours(
  queryClient: QueryClient,
  anilistId: number,
): Promise<number[] | null> {
  const neighbours = await cachedAniListNeighbours(queryClient, anilistId).catch(
    nullUnlessCancelled,
  );
  return neighbours?.later ?? null;
}

/**
 * Catalogue record backing a movie that arrived without one. Letterboxd uses
 * its public film page's typed movie/TV resolution instead. Disabled once the item already has a Trakt id
 * (it *is* a catalogue record then), or a TMDB id — those take the exact
 * `useTraktIdentityQuery` id lookup instead of this fuzzy title+year text
 * search (wrong-match risk).
 * Merge the result with `mergeCatalogueMetadata` (lib/providers/merge-metadata.ts).
 */
export function useMovieCatalogueQuery(item: NormalizedMediaItem | undefined) {
  const title = item?.title ?? '';
  const via = useMovieSearchVia();
  return useQuery({
    ...movieSearchQuery(title, item?.year, via),
    enabled:
      item != null &&
      item.type === 'MOVIE' &&
      item.externalIds.letterboxd == null &&
      item.externalIds.trakt == null &&
      item.externalIds.tmdb == null &&
      title !== '',
  });
}

/**
 * Catalogue record for an item that knows its TMDB id but not its Trakt one —
 * today that's a filmography credit opened from the person screen
 * (TMDB-normalized, so MOVIE/TV only). Trakt-shaped when Trakt has
 * credentials, else Simkl's (plan 0034 KTD-8 — this call is unconditional,
 * unlike `enrich.ts`'s gated one, so it's exactly the caller a non-BYO build
 * would otherwise silently starve). The discovered record merges in via
 * `mergeCatalogueMetadata`, lighting up the trakt-id-keyed detail sections
 * (seasons, cast, studios) when Trakt answered, or the tmdb/imdb/mal ids
 * Simkl's answer carries otherwise. Shares its cache entry with the fan-out's
 * `cachedTraktLookup`.
 */
export function useTraktIdentityQuery(item: NormalizedMediaItem | undefined) {
  const tmdbId = item?.externalIds.tmdb;
  const kind = item?.type === 'TV' ? 'show' : 'movie';
  const via = useIdentityLookupVia();
  return useQuery({
    ...identityLookupQuery(via, { source: 'tmdb', id: tmdbId ?? 0, kind }),
    enabled:
      item != null &&
      (item.type === 'MOVIE' || item.type === 'TV') &&
      item.externalIds.trakt == null &&
      tmdbId != null,
  });
}
