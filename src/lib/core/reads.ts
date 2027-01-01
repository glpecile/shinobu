import * as Effect from 'effect/Effect';

import {
  getCurrentAnime,
  getCurrentManga,
  getEntryState,
  getViewer as getAniListViewer,
} from '@/lib/providers/anilist/reads';
import type { AniListCurrentEntry, AniListMangaEntry } from '@/lib/providers/anilist/normalize';
import type { HardcoverLibraryEntry } from '@/lib/providers/hardcover/normalize';
import {
  getBookEntry,
  getLibrary,
  getViewer as getHardcoverViewer,
} from '@/lib/providers/hardcover/reads';
import { getDiary } from '@/lib/providers/letterboxd/diary';
import { getFilmItem } from '@/lib/providers/letterboxd/film';
import { getLetterboxdFilmWatch, resolveFilmSlug } from '@/lib/providers/letterboxd/watched';
import {
  getWatchlist as getLetterboxdWatchlist,
  getWatchlistPage,
  WATCHLIST_PAGE_SIZE,
} from '@/lib/providers/letterboxd/watchlist';
import type { SerializdDeps } from '@/lib/providers/serializd/deps';
import { getSerializdDiary } from '@/lib/providers/serializd/diary';
import { resolveSeasonId } from '@/lib/providers/serializd/season-id';
import {
  getSerializdTrackingLists,
  serializdTrackingState,
} from '@/lib/providers/serializd/tracking';
import {
  getSerializdWatchedShows,
  getSerializdWatchlist,
  type SerializdWatchedShow,
} from '@/lib/providers/serializd/watched';
import type { SimklLibrary, SimklWatchStatus } from '@/lib/providers/simkl/normalize';
import { getAllItems, getCalendar, type SimklCalendarKind } from '@/lib/providers/simkl/reads';
import {
  getShowWatchedProgress,
  getWatchedMovies,
  getWatchlist as getTraktWatchlist,
} from '@/lib/providers/trakt/reads';
import { getWikidataLetterboxdSlug } from '@/lib/providers/wikidata/letterboxd-slug';
import type { NormalizedDiaryEntry, NormalizedMediaItem } from '@/types/media';

import {
  orNull,
  ReadCancelled,
  type CachedPages,
  type CachedRead,
  type ProviderDeps,
  type ShinobuEnv,
} from './env';
import {
  anilistKeys,
  hardcoverQueryKeys,
  letterboxdQueryKeys,
  serializdQueryKeys,
  simklQueryKeys,
  traktQueryKeys,
} from './query-keys';

/** Shared reads, with one definition per cache key. */

const FOREVER = { staleMs: Number.POSITIVE_INFINITY, gcMs: Number.POSITIVE_INFINITY };

/** The window of a list that only the user changes. Shinobu's own writes invalidate it. */
export const LIBRARY_STALE_MS = 15 * 60_000;

/** The window of a history read. */
export const DIARY_STALE_MS = 5 * 60_000;


export function traktShowProgressRead(env: ProviderDeps, traktId: number) {
  return {
    key: traktQueryKeys.showProgress(traktId),
    run: () => getShowWatchedProgress(env.trakt, { traktId }),
  };
}

export function traktWatchedMoviesRead(env: ProviderDeps) {
  return {
    key: traktQueryKeys.watchedMovies(),
    run: () => getWatchedMovies(env.trakt),
  };
}

/** Trakt's type=all read covers movies and shows in one call. */
export function traktWatchlistRead(env: ProviderDeps) {
  return {
    key: traktQueryKeys.watchlist('all', 'added', 'desc'),
    run: () => getTraktWatchlist(env.trakt, { type: 'all', sortBy: 'added', sortHow: 'desc' }),
    staleMs: LIBRARY_STALE_MS,
  };
}


/** One status bucket of the Simkl library, or all of it. */
export function simklLibraryRead(
  env: ProviderDeps,
  status?: SimklWatchStatus,
): CachedRead<SimklLibrary> {
  return {
    key: simklQueryKeys.allItems(undefined, status),
    run: () => getAllItems(env.simkl, status == null ? {} : { status }),
    staleMs: LIBRARY_STALE_MS,
  };
}

/** Reads a library snapshot. When a log cancels the read, it reads again. */
export function simklLibrary(
  env: ShinobuEnv,
  options: { status?: SimklWatchStatus; staleMs?: number } = {},
): Effect.Effect<SimklLibrary, unknown> {
  const { status, staleMs = LIBRARY_STALE_MS } = options;
  return env.cache
    .getOrFetch({ ...simklLibraryRead(env, status), staleMs })
    .pipe(
      Effect.catch((error) =>
        error instanceof ReadCancelled ? simklLibrary(env, options) : Effect.fail(error),
      ),
    );
}

/** The Simkl CDN files are about 1.5 MB and carry five-hour upstream cache headers. */
const SIMKL_CALENDAR_STALE_MS = 60 * 60_000;

export function simklCalendarRead(env: ProviderDeps, kind: SimklCalendarKind) {
  return {
    key: simklQueryKeys.calendar(kind),
    run: () => getCalendar(env.simkl, kind),
    staleMs: SIMKL_CALENDAR_STALE_MS,
    gcMs: SIMKL_CALENDAR_STALE_MS,
  };
}


/**
 * Each list read feeds two surfaces through one request (anime: Up Next and the
 * watchlist; manga: Continue Reading and the reading list), as the 30 req/min
 * budget requires. This window keeps the second reader off the wire; logs and
 * watchlist writes invalidate the reads, so it never hides the user's own change.
 */
const LIST_ENTRIES_STALE_MS = 60_000;

/** The viewer the list reads are keyed by, fetched once per session. */
export function anilistViewerRead(env: ProviderDeps) {
  return {
    key: anilistKeys.viewer(),
    run: () => getAniListViewer(env.anilist),
    ...FOREVER,
  };
}

export function anilistCurrentAnimeRead(env: ShinobuEnv): CachedRead<AniListCurrentEntry[]> {
  return {
    key: anilistKeys.currentAnimeEntries(),
    run: () =>
      env.cache
        .getOrFetch(anilistViewerRead(env))
        .pipe(Effect.flatMap((viewer) => getCurrentAnime(env.anilist, { viewerId: viewer.id }))),
    staleMs: LIST_ENTRIES_STALE_MS,
  };
}

/**
 * The manga list read behind Continue Reading, the reading list and the
 * diary's reading bridge.
 */
export function anilistCurrentMangaRead(env: ShinobuEnv): CachedRead<AniListMangaEntry[]> {
  return {
    key: anilistKeys.currentMangaEntries(),
    run: () =>
      env.cache
        .getOrFetch(anilistViewerRead(env))
        .pipe(Effect.flatMap((viewer) => getCurrentManga(env.anilist, { viewerId: viewer.id }))),
    staleMs: LIST_ENTRIES_STALE_MS,
  };
}

/** The viewer's recorded state for one media. */
export function anilistEntryStateRead(env: ShinobuEnv, mediaId: number) {
  return {
    key: anilistKeys.entryState(mediaId, env.anilistRevision()),
    run: () => getEntryState(env.anilist, { mediaId }),
  };
}


/** The same RSS window serves the diary and every film's dated plays. */
export function letterboxdDiaryRead(env: ProviderDeps): CachedRead<NormalizedDiaryEntry[]> {
  return {
    key: letterboxdQueryKeys.diary(env.letterboxd.username ?? ''),
    run: () => getDiary(env.letterboxd, { page: 1 }),
    staleMs: DIARY_STALE_MS,
    // The unified page settles failures itself; don't delay it with retries.
    retry: false,
  };
}

export function letterboxdWatchlistRead(
  env: ProviderDeps,
  username: string,
): CachedRead<NormalizedMediaItem[]> {
  return {
    key: letterboxdQueryKeys.watchlist(username),
    run: () => getLetterboxdWatchlist(env.letterboxd),
    staleMs: LIBRARY_STALE_MS,
  };
}

/** The paginated watchlist. Page 1 uses the single-page cache entry. Invalidate both keys. */
export function letterboxdWatchlistPages(
  env: ShinobuEnv,
  username: string,
): CachedPages<NormalizedMediaItem[]> {
  return {
    key: letterboxdQueryKeys.watchlistPages(username),
    page: (page) =>
      page === 1
        ? env.cache.getOrFetch(letterboxdWatchlistRead(env, username))
        : getWatchlistPage(env.letterboxd, { page }),
    hasNext: (last) => last.length >= WATCHLIST_PAGE_SIZE,
  };
}

/** Public film page identities, persisted on every platform. */
export function letterboxdFilmRead(
  env: ProviderDeps,
  slug: string,
  hasTmdb: boolean,
): CachedRead<NormalizedMediaItem | null> {
  return {
    key: [...letterboxdQueryKeys.film(slug), hasTmdb],
    run: () => getFilmItem({ fetch: env.letterboxd.fetch, tmdb: hasTmdb ? env.tmdb : null }, slug),
    staleMs: 24 * 60 * 60_000,
    retry: false,
  };
}

/** A film page identity. Non-cancellation failures resolve to null. */
export function cachedLetterboxdFilm(env: ShinobuEnv, slug: string) {
  return orNull(env.cache.getOrFetch(letterboxdFilmRead(env, slug, env.tmdb.token !== '')));
}

/**
 * A film's slug, from its TMDB id, for an item that arrived without one. Null when Letterboxd
 * lacks the film. A Cloudflare challenge (403, or 502 from the web proxy) asks Wikidata.
 */
export function letterboxdSlugRead(env: ProviderDeps, tmdbId: number) {
  return {
    key: letterboxdQueryKeys.slug(tmdbId),
    run: () =>
      resolveFilmSlug(env.letterboxd, tmdbId).pipe(
        Effect.catchTag('ProviderNetworkError', (blocked) =>
          blocked.status === 403 || blocked.status === 502
            ? getWikidataLetterboxdSlug({ fetch: env.http }, tmdbId).pipe(
                Effect.orElseSucceed(() => null),
                Effect.flatMap((slug) =>
                  slug == null ? Effect.fail(blocked) : Effect.succeed(slug),
                ),
              )
            : Effect.fail(blocked),
        ),
      ),
    ...FOREVER,
    retry: false as const,
  };
}

/** Account-keyed watches are independent of the public film identity cache. */
export function letterboxdFilmWatchRead(
  env: ShinobuEnv,
  username: string | null,
  item: NormalizedMediaItem,
) {
  return {
    key: letterboxdQueryKeys.filmWatch(username ?? '', item),
    run: () =>
      Effect.gen(function* () {
        const tmdb = item.externalIds.tmdb;
        const slug =
          item.externalIds.letterboxd ??
          (tmdb == null
            ? null
            : yield* env.cache.getOrFetch({ ...letterboxdSlugRead(env, tmdb), linked: true }));
        if (slug == null) return null;
        return yield* getLetterboxdFilmWatch(
          { ...env.letterboxd, username },
          { ...item, externalIds: { ...item.externalIds, letterboxd: slug } },
        );
      }),
    staleMs: 60 * 60_000,
    retry: false as const,
  };
}


/** The deps with the session only while it belongs to `username`. */
function serializdFor(env: ProviderDeps, username: string | null): SerializdDeps {
  const deps = env.serializd;
  return { ...deps, session: deps.session?.username === username ? deps.session : null };
}

/** The diary's first page, read to check for an episode before a write. */
export function serializdDiaryHeadRead(env: ProviderDeps, username: string) {
  return {
    key: serializdQueryKeys.diaryHead(username),
    run: () => getSerializdDiary(serializdFor(env, username), { page: 1 }),
    offline: true as const,
    retry: false as const,
  };
}

/**
 * The Serializd id a season's writes key on. A found id stays cached. A miss
 * (a season Serializd has not ingested yet) is read again.
 */
export function serializdSeasonIdRead(
  env: ProviderDeps,
  tmdbId: number,
  season: number,
): CachedRead<number | null> {
  return {
    key: serializdQueryKeys.seasonId(tmdbId, season),
    run: () => resolveSeasonId(env.serializd, { tmdbId, seasonNumber: season }),
    staleMs: (id) => (id == null ? 0 : Number.POSITIVE_INFINITY),
    gcMs: Number.POSITIVE_INFINITY,
    offline: true,
    retry: false,
  };
}

export function serializdWatchedShowsRead(env: ProviderDeps, username: string | null) {
  return {
    key: serializdQueryKeys.watchedShows(username ?? ''),
    run: () => getSerializdWatchedShows(serializdFor(env, username)),
    staleMs: 5 * 60_000,
    retry: false as const,
  };
}

export function serializdWatchlistRead(env: ProviderDeps, username: string | null) {
  return {
    key: serializdQueryKeys.watchlist(username ?? ''),
    run: () => getSerializdWatchlist(serializdFor(env, username)),
    staleMs: LIBRARY_STALE_MS,
  };
}

export function serializdTrackingListsRead(env: ProviderDeps, username: string | null) {
  return {
    key: serializdQueryKeys.trackingLists(username ?? ''),
    run: () => getSerializdTrackingLists(serializdFor(env, username)),
    staleMs: 5 * 60_000,
    retry: false as const,
  };
}

export function findWatchedShow(shows: readonly SerializdWatchedShow[], tmdbId: number) {
  return shows.find((show) => show.item.externalIds.tmdb === tmdbId);
}

/**
 * The show's status for a pause or drop: the three status lists read fresh,
 * and the watched snapshot from cache only when no list holds the show.
 */
export const serializdTracking = Effect.fnUntraced(function* (env: ShinobuEnv, tmdbId: number) {
  const username = env.serializd.session?.username ?? null;
  const lists = yield* env.cache.getOrFetch({
    ...serializdTrackingListsRead(env, username),
    staleMs: 0,
  });
  const listed = serializdTrackingState(lists, tmdbId, undefined);
  if (listed != null) return listed;
  const watched = yield* env.cache.getOrFetch(serializdWatchedShowsRead(env, username));
  return serializdTrackingState(lists, tmdbId, findWatchedShow(watched, tmdbId));
});


export function hardcoverViewerRead(env: ProviderDeps) {
  return {
    key: hardcoverQueryKeys.viewer(),
    run: () => getHardcoverViewer(env.hardcover),
    ...FOREVER,
  };
}

/** The viewer's library entry for one book: its status, the read in progress and the page count. */
export function hardcoverBookEntryRead(env: ProviderDeps, bookId: number) {
  return {
    key: hardcoverQueryKeys.bookEntry(bookId),
    run: () => getBookEntry(env.hardcover, bookId),
  };
}

/** The one library read behind Continue Reading, the reading list and details. */
export function hardcoverShelvesRead(env: ProviderDeps): CachedRead<HardcoverLibraryEntry[]> {
  return {
    key: hardcoverQueryKeys.shelves(),
    run: () => getLibrary(env.hardcover),
    staleMs: LIBRARY_STALE_MS,
    gcMs: Number.POSITIVE_INFINITY,
  };
}
