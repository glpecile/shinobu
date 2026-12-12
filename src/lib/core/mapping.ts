import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';

import { ProviderNetworkError, ProviderRateLimitError } from '@/lib/providers/errors';
import { getEpisodeSchedule } from '@/lib/providers/anilist/episodes';
import {
  fetchAniZipEpisodeMap,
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
import { lookupPublicSimklId } from '@/lib/providers/simkl/public-id';
import type { SeasonLayout } from '@/lib/providers/mapping/season-layout';
import {
  getSimklAnimeEpisodes,
  getSimklItem,
  lookupByExternalId as lookupSimklByExternalId,
  simklNumbersFromOne,
  type SimklLookupParams,
} from '@/lib/providers/simkl/reads';
import { usableSimklSession } from '@/lib/providers/simkl/session';
import {
  findByImdbId,
  findByTvdbId,
  getTvSeasonLayout,
  searchMovie,
  searchTitles,
} from '@/lib/providers/tmdb/reads';
import { getShowSeasonLayout, lookupByExternalId, searchMedia } from '@/lib/providers/trakt/reads';
import { Provider } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import { fromPromise, orNull, type CachedRead, type ProviderDeps, type ShinobuEnv } from './env';
import {
  mappingQueryKeys,
  type IdentityLookupVia,
  type MovieSearchVia,
  type SeasonLayoutVia,
  type SimklVia,
  type TmdbVia,
} from './query-keys';

/**
 * Cross-provider identity lookups (plan 0011 decisions 5–6): ani.zip bridges
 * AniList ↔ TVDB/TMDB/IMDB, and Trakt `/search` turns foreign ids or a
 * title+year into a full catalogue record. Every lookup is cached forever
 * (mappings don't churn) — per answering source: session-dependent lookups
 * carry a `via` key segment so connecting a provider mid-session is a
 * cache miss, not a stale lesser-shaped record — and degrades to `null` on a
 * miss.
 */

/** Trakt lookups require a configured BYO client id. */
function traktHasCredentials(env: ProviderDeps): boolean {
  return env.trakt.clientId !== '';
}

export function identityLookupVia(env: ProviderDeps): IdentityLookupVia {
  if (traktHasCredentials(env)) return Provider.Trakt;
  return simklVia(env);
}

export function simklVia(env: ProviderDeps): SimklVia {
  return usableSimklSession(env.simkl.tokens) != null ? Provider.Simkl : 'public';
}

export function movieSearchVia(env: ProviderDeps): MovieSearchVia {
  if (traktHasCredentials(env)) return Provider.Trakt;
  return tmdbVia(env);
}

/** TMDB-only lookups still vary: the BYO token can be saved mid-session. */
export function tmdbVia(env: ProviderDeps): TmdbVia {
  return env.tmdb.token === '' ? 'none' : 'tmdb';
}

function seasonLayoutVia(env: ProviderDeps): SeasonLayoutVia {
  const tmdb = env.tmdb.token !== '';
  const trakt = traktHasCredentials(env);
  if (tmdb && trakt) return 'tmdb+trakt';
  if (tmdb) return 'tmdb';
  if (trakt) return Provider.Trakt;
  return 'none';
}

const FOREVER = { staleMs: Number.POSITIVE_INFINITY, gcMs: Number.POSITIVE_INFINITY };

// ani.zip maps a new release within days; a day matches the persisted snapshot's age.
const UNMAPPED_STALE_MS = 24 * 60 * 60_000;

function isTransientLookupFailure(error: unknown): boolean {
  return (
    error instanceof ProviderRateLimitError ||
    (error instanceof ProviderNetworkError && (error.status == null || error.status >= 500))
  );
}

/**
 * A lookup's catch: a definitive answer (auth, decode, 4xx) caches as a miss;
 * a rate limit, 5xx or network failure fails so nothing is cached and the
 * next caller retries. `orNull` turns that failure into `null` for callers.
 */
function orMiss<A>(effect: Effect.Effect<A, unknown>): Effect.Effect<A | null, unknown> {
  return effect.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause) || isTransientLookupFailure(Cause.squash(cause))
        ? Effect.failCause(cause)
        : Effect.succeed(null),
    ),
  );
}

export function aniZipIdsRead(
  env: ProviderDeps,
  lookup: AniZipLookup,
): CachedRead<AniZipIds | null> {
  return {
    key: mappingQueryKeys.anizip(lookup),
    run: () => fromPromise(() => fetchAniZipIds(env.http, lookup)),
    ...FOREVER,
    detached: true,
  };
}

/**
 * Resolves null on failure without caching it, so the next call retries, or
 * the stale record it had. No query retries: callers await these in sequence.
 * An AniList-keyed answer with no TVDB or TMDB id is a new release ani.zip
 * has not mapped yet, so it goes stale; every other answer never churns.
 */
export function cachedAniZipIds(
  env: ShinobuEnv,
  lookup: AniZipLookup,
): Effect.Effect<AniZipIds | null> {
  return env.cache
    .getOrFetch({
      ...aniZipIdsRead(env, lookup),
      staleMs: (ids) =>
        'anilistId' in lookup && ids?.tvdb == null && ids?.tmdb == null
          ? UNMAPPED_STALE_MS
          : Number.POSITIVE_INFINITY,
      retry: false,
    })
    .pipe(
      Effect.catch(() =>
        Effect.sync(
          () => env.cache.peek<AniZipIds | null>(mappingQueryKeys.anizip(lookup)) ?? null,
        ),
      ),
    );
}

/** Whether a TMDB-keyed title is animated, the gate on every AniList lookup for one. */
export function isAnimated(item: NormalizedMediaItem): boolean {
  return (
    (item.type === 'MOVIE' || item.type === 'TV') &&
    item.genres?.some((genre) => /anim/i.test(genre)) === true
  );
}

export function aniListByTitleRead(
  env: ProviderDeps,
  item: NormalizedMediaItem,
): CachedRead<number | null> {
  return {
    key: mappingQueryKeys.anilistTitleSearch(item.type, item.title, item.year),
    run: () =>
      searchAniList(env.anilist, { query: item.title }).pipe(
        Effect.map((results) => pickAniListMatch(results, item)?.externalIds.anilist ?? null),
        orMiss,
      ),
    ...FOREVER,
  };
}

/**
 * The AniList id of an animated TMDB title that ani.zip doesn't map, by title
 * and year (`pickAniListMatch`). Forever-cached, misses included, so a title
 * costs one AniList request ever. Null without a year or the Animation genre.
 */
export function cachedAniListIdByTitle(
  env: ShinobuEnv,
  item: NormalizedMediaItem,
): Effect.Effect<number | null, unknown> {
  if (item.year == null || item.title === '' || !isAnimated(item)) return Effect.succeed(null);
  return orNull(env.cache.getOrFetch(aniListByTitleRead(env, item)));
}

/**
 * Spaces the bundled client id's lookup GETs to 8/s, under Simkl's 10 GET/s,
 * since a cold diary page can ask for many at once. Cache hits skip it: it
 * runs in the reads only. Each wait starts once the previous GET
 * leaves, so timers held up by a JS pause can't release a burst, and a read
 * cancelled while it waits sends nothing.
 */
let simklQueue: Promise<unknown> = Promise.resolve();
const simklSlot = fromPromise((signal): Promise<void> => {
  const turn = simklQueue.then(() => signal.throwIfAborted());
  simklQueue = turn.then(
    () => new Promise((resolve) => setTimeout(resolve, 125)),
    () => undefined,
  );
  return turn;
});

export function simklLookupRead(
  env: ShinobuEnv,
  params: SimklLookupParams,
  via: SimklVia,
): CachedRead<NormalizedMediaItem | null> {
  return {
    key: mappingQueryKeys.simklLookup(params, via),
    run: () =>
      Effect.gen(function* () {
        yield* simklSlot;
        if (via === 'public') {
          const id = yield* lookupPublicSimklId(env.simkl, params);
          return id == null ? null : yield* env.cache.getOrFetch(simklItemRead(env, id));
        }
        const results = yield* lookupSimklByExternalId(env.simkl, params);
        return results[0] ?? null;
      }),
    ...FOREVER,
  };
}

/**
 * Not `FOREVER`, unlike every other mapping here: the episode table is the one
 * ani.zip read whose *content* changes — a just-aired episode lands in the
 * dataset hours after it airs, and a forever-cached miss would keep skipping
 * Trakt/Serializd for the rest of the session (plan 0027 KTD4). One flat window
 * for hits and misses alike self-heals that lag on the next log action.
 */
const EPISODE_MAP_MS = 60 * 60_000;
// Match gcMs to the window: a short one would evict the decode of a ~1 MB
// document long before it goes stale, re-downloading it per log.
const EPISODE_MAP = { staleMs: EPISODE_MAP_MS, gcMs: EPISODE_MAP_MS };

const scheduleErrors = new WeakSet<object>();

export function episodeMapRead(
  env: ProviderDeps,
  anilistId: number,
): CachedRead<AniZipEpisodeMapping> {
  return {
    key: mappingQueryKeys.anizipEpisodes(anilistId),
    run: () =>
      fromPromise((signal) =>
        fetchAniZipEpisodeMap(env.http, { anilistId }, () =>
          Effect.runPromise(getEpisodeSchedule(env.anilist, anilistId), { signal }).catch(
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
      ),
    ...EPISODE_MAP,
  };
}

/**
 * Entry-to-canonical mapping for writes. Restrict the roughly 1 MB episode table to callers
 * that need episode placement.
 */
export function cachedAniZipEpisodeMap(
  env: ShinobuEnv,
  anilistId: number,
): Effect.Effect<AniZipEpisodeMapping, unknown> {
  return env.cache
    .getOrFetch(episodeMapRead(env, anilistId))
    .pipe(
      Effect.catch((error) =>
        error instanceof Error && scheduleErrors.has(error)
          ? Effect.succeed('unverified' as const)
          : orNull(Effect.fail(error)),
      ),
    );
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
export function seasonLayoutRead(
  env: ProviderDeps,
  tmdbId: number | undefined,
  traktId: number | undefined,
): CachedRead<SeasonLayout | null> {
  const via = seasonLayoutVia(env);
  return {
    key: mappingQueryKeys.seasonLayout(tmdbId ?? null, traktId ?? null, via),
    run: () =>
      Effect.gen(function* () {
        let transientFailure: unknown;
        const miss = Effect.catch((error: unknown) =>
          Effect.sync(() => {
            if (isTransientLookupFailure(error)) transientFailure = error;
            return null;
          }),
        );
        if (tmdbId != null) {
          const layout = yield* getTvSeasonLayout(env.tmdb, { tmdbId }).pipe(miss);
          // An empty array means TMDB answered but knows no seasons — fall
          // through to Trakt rather than treating "no data" as an answer.
          if (layout != null && layout.length > 0) return layout;
        }
        // Trakt season layout needs a BYO client id. TMDB can supply the layout with a
        // configured read token.
        if (traktId != null && (via === 'tmdb+trakt' || via === Provider.Trakt)) {
          const layout = yield* getShowSeasonLayout(env.trakt, { traktId }).pipe(miss);
          if (layout != null && layout.length > 0) return layout;
        }
        if (transientFailure != null) return yield* Effect.fail(transientFailure);
        return null;
      }),
    ...EPISODE_MAP,
  };
}

export function cachedSeasonLayout(
  env: ShinobuEnv,
  ids: { tmdb?: number; trakt?: number },
): Effect.Effect<SeasonLayout | null, unknown> {
  const tmdbId = ids.tmdb;
  const traktId = ids.trakt;
  if (tmdbId == null && traktId == null) return Effect.succeed(null);
  return orNull(env.cache.getOrFetch(seasonLayoutRead(env, tmdbId, traktId)));
}

interface IdentityLookup {
  source: 'tvdb' | 'tmdb' | 'imdb';
  id: number | string;
  kind: 'movie' | 'show';
}

/**
 * A foreign id (TVDB/TMDB/IMDB) → a full catalogue record, Trakt-shaped when
 * Trakt has credentials, else Simkl's record.
 */
export function identityLookupRead(
  env: ShinobuEnv,
  via: IdentityLookupVia,
  params: IdentityLookup,
): CachedRead<NormalizedMediaItem | null> {
  if (via === Provider.Trakt) {
    return {
      key: mappingQueryKeys.traktLookup(params.source, params.id, params.kind, via),
      run: () => orMiss(lookupByExternalId(env.trakt, params)),
      ...FOREVER,
    };
  }
  return simklLookupRead(
    env,
    {
      type: params.kind,
      ...(params.source === 'tvdb' ? { tvdb: Number(params.id) } : {}),
      ...(params.source === 'tmdb' ? { tmdb: Number(params.id) } : {}),
      ...(params.source === 'imdb' ? { imdb: String(params.id) } : {}),
    },
    via,
  );
}

export function cachedTraktLookup(
  env: ShinobuEnv,
  params: IdentityLookup,
): Effect.Effect<NormalizedMediaItem | null, unknown> {
  return orNull(env.cache.getOrFetch(identityLookupRead(env, identityLookupVia(env), params)));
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
export function movieSearchRead(
  env: ProviderDeps,
  title: string,
  year: number | undefined,
  via: MovieSearchVia,
): CachedRead<NormalizedMediaItem | null> {
  return {
    key: mappingQueryKeys.traktSearch(title, year, via),
    run: () => {
      if (via === 'none') return Effect.succeed(null);
      const results =
        via === Provider.Trakt
          ? // limit 10, not 5: an upcoming film can rank below a popular classic
            // sharing its title, and the year gate needs it in the result set.
            searchMedia(env.trakt, { query: title, limit: 10 })
          : searchMovie(env.tmdb, { query: title, year });
      return results.pipe(
        Effect.map((found) => pickMovieMatch(found, year, title)),
        orMiss,
      );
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
  env: ShinobuEnv,
  tvdbId: number,
): Effect.Effect<number | null, unknown> {
  return orNull(
    env.cache.getOrFetch({
      key: mappingQueryKeys.tmdbFind(tvdbId, tmdbVia(env)),
      run: () => orMiss(findByTvdbId(env.tmdb, { tvdbId })),
      ...FOREVER,
    }),
  );
}

export function cachedTraktTextSearch(
  env: ShinobuEnv,
  title: string,
  year: number | undefined,
): Effect.Effect<NormalizedMediaItem | null, unknown> {
  return orNull(env.cache.getOrFetch(movieSearchRead(env, title, year, movieSearchVia(env))));
}

/**
 * Title+year → TMDB movie id via TMDB `/search/movie` — the tracker-free way a
 * Letterboxd-only film (slug + title + year, no Trakt to text-search) acquires
 * the id the TMDB-first detail read needs. `pickMovieMatch`'s year gate rejects
 * a same-title different-year film rather than serving wrong metadata. Forever-
 * cached like every mapping; null on a miss (or without a TMDB token).
 */
export function cachedTmdbMovieIdByTitle(
  env: ShinobuEnv,
  params: { title: string; year: number | undefined },
): Effect.Effect<number | null, unknown> {
  return orNull(
    env.cache.getOrFetch({
      key: mappingQueryKeys.tmdbMovieSearch(params.title, params.year, tmdbVia(env)),
      run: () => orMiss(searchTmdbMovieId(env, params)),
      ...FOREVER,
    }),
  );
}

/**
 * The TMDB record of an AniList anime that ani.zip doesn't map, by title and
 * year (`pickAnimeTmdbMatch`). `isFilm` says TMDB filed it as a movie.
 * Forever-cached, misses included, like the other title lookups here.
 */
export function cachedTmdbAnimeMatch(
  env: ShinobuEnv,
  item: NormalizedMediaItem,
): Effect.Effect<{ tmdbId: number; isFilm: boolean } | null, unknown> {
  const anilistId = item.externalIds.anilist;
  if (anilistId == null || env.tmdb.token === '') return Effect.succeed(null);
  const query = (item.titles?.english ?? item.title).replace(/\s*\(\d{4}\)$/, '');
  return orNull(
    env.cache.getOrFetch({
      key: mappingQueryKeys.tmdbAnimeSearch(anilistId, tmdbVia(env)),
      run: () =>
        searchTitles(env.tmdb, { query }).pipe(
          Effect.map((results) => {
            const match = pickAnimeTmdbMatch(results, item);
            const tmdbId = match?.externalIds.tmdb;
            return tmdbId == null ? null : { tmdbId, isFilm: match?.type === 'MOVIE' };
          }),
          orMiss,
        ),
      ...FOREVER,
    }),
  );
}

/**
 * `primary_release_year` is a recall fix — TMDB ranks by popularity, so a
 * brand-new film sharing its title with a classic falls off page 1 and the
 * year gate never sees it (Labyrinth 2025, Motor City 2025). But it filters
 * *exactly*, which would also delete `pickMovieMatch`'s ±1 festival-vs-wide-
 * release tolerance — so a miss retries unfiltered and re-runs the same gate.
 * The second request only ever fires on a miss.
 */
const searchTmdbMovieId = Effect.fnUntraced(function* (
  env: ProviderDeps,
  params: { title: string; year: number | undefined },
) {
  const gated = pickMovieMatch(
    yield* searchMovie(env.tmdb, { query: params.title, year: params.year }),
    params.year,
    params.title,
  );
  if (gated != null || params.year == null) return gated?.externalIds.tmdb ?? null;
  const results = yield* searchMovie(env.tmdb, { query: params.title });
  return pickMovieMatch(results, params.year, params.title)?.externalIds.tmdb ?? null;
});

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
  env: ShinobuEnv,
  params: { title: string; year: number | undefined },
): Effect.Effect<number | null, unknown> {
  return orNull(
    env.cache.getOrFetch({
      key: mappingQueryKeys.anilistFilmSearch(params.title, params.year),
      run: () =>
        searchAnimeFilms(env.anilist, { query: params.title }).pipe(
          Effect.map(
            (results) =>
              pickAnimeFilmMatch(results, params.year, params.title)?.externalIds.anilist ?? null,
          ),
          orMiss,
        ),
      ...FOREVER,
    }),
  );
}

function cachedAniListNeighbours(env: ShinobuEnv, anilistId: number) {
  return orNull(
    env.cache.getOrFetch({
      key: mappingQueryKeys.anilistNeighbours(anilistId),
      run: () => orMiss(getSeriesNeighbours(env.anilist, { mediaId: anilistId })),
      // Not forever: a miss can be AniList's rate limit, not an answer.
      ...EPISODE_MAP,
    }),
  );
}

/**
 * The ids Simkl links to the anime that `params` names, or null when Simkl has
 * no anime record for it.
 */
export const cachedSimklAnimeIds = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  params: SimklLookupParams,
): Effect.fn.Return<NormalizedMediaItem['externalIds'] | null, unknown> {
  // Not forever here: a premiere-day miss must not outlive Simkl linking the show.
  const match = yield* orNull(
    env.cache.getOrFetch({
      ...simklLookupRead(env, params, simklVia(env)),
      staleMs: EPISODE_MAP_MS,
    }),
  );
  const simklId = match?.type === 'ANIME' ? match.externalIds.simkl : undefined;
  if (simklId == null) return null;
  const item = yield* orNull(env.cache.getOrFetch(simklItemRead(env, simklId)));
  return item?.externalIds ?? null;
});

/**
 * Whether Simkl's own record for the AniList entry numbers its episodes as
 * AniList does. False on any miss.
 */
export const cachedSimklNumbersMatchAniList = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  anilistId: number,
): Effect.fn.Return<boolean, unknown> {
  const ids = yield* cachedSimklAnimeIds(env, { anilist: anilistId });
  const simklId = ids?.anilist === anilistId ? ids.simkl : undefined;
  if (simklId == null) return false;
  const rows = yield* orNull(
    env.cache.getOrFetch({
      key: mappingQueryKeys.simklEpisodes(simklId),
      run: () => Effect.andThen(simklSlot, getSimklAnimeEpisodes(env.simkl, { simklId })),
      ...EPISODE_MAP,
    }),
  );
  return rows != null && simklNumbersFromOne(rows);
});

/** A Simkl record with every id it links. Needs no Simkl session. */
export function simklItemRead(
  env: ProviderDeps,
  simklId: number,
): CachedRead<NormalizedMediaItem | null> {
  return {
    key: mappingQueryKeys.simklItem(simklId),
    run: () => Effect.andThen(simklSlot, getSimklItem(env.simkl, { simklId })),
    // Simkl fills a new release's ids in over its first days.
    ...EPISODE_MAP,
  };
}

/** The TMDB movie or show behind an IMDb title id. Null on a miss or without a TMDB token. */
export function tmdbByImdbRead(env: ProviderDeps, imdbId: string, via: TmdbVia) {
  return {
    key: mappingQueryKeys.tmdbImdbFind(imdbId, via),
    run: () => (via === 'none' ? Effect.succeed(null) : orMiss(findByImdbId(env.tmdb, { imdbId }))),
    ...FOREVER,
  };
}

/**
 * A split-cour sequel's prequel, for continuing its ani.zip table when ani.zip
 * hasn't mapped the sequel yet. `'none'` means AniList lists no anime prequel;
 * null means unknown. Write actions only.
 */
export function cachedAniListPrequel(
  env: ShinobuEnv,
  anilistId: number,
): Effect.Effect<{ id: number; episodes: number } | 'none' | null, unknown> {
  return Effect.map(
    cachedAniListNeighbours(env, anilistId),
    (neighbours) => neighbours?.prequel ?? null,
  );
}

export function cachedAniListLaterCours(
  env: ShinobuEnv,
  anilistId: number,
): Effect.Effect<number[] | null, unknown> {
  return Effect.map(
    cachedAniListNeighbours(env, anilistId),
    (neighbours) => neighbours?.later ?? null,
  );
}
