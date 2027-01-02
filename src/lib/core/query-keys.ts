import type { AnimeFormatFilter, AnimeSeasonWindow } from '@/lib/providers/anilist/season';
import type { HardcoverListKind } from '@/lib/providers/hardcover/lists';
import type { HardcoverAuthorKey } from '@/lib/providers/hardcover/reads';
import type { LetterboxdListKind } from '@/lib/providers/letterboxd/lists';
import type { AniZipLookup } from '@/lib/providers/mapping/anizip';
import type { SerializdListKind } from '@/lib/providers/serializd/lists';
import type {
  SimklLibraryBucket,
  SimklTrendingKind,
  SimklWatchStatus,
} from '@/lib/providers/simkl/normalize';
import type { SimklCalendarKind, SimklLookupParams } from '@/lib/providers/simkl/reads';
import { Provider } from '@/lib/providers/types';
import type { MediaType, NormalizedMediaItem } from '@/types/media';

/**
 * The search-query key roots, in one RN-free place — same arrangement as
 * `diary-pages.ts`'s `DIARY_QUERY_ROOT`: the provider query-key builders
 * derive their `searchRoot()` from these, and the details-screen cache scan
 * reads them, so the two can't drift and the scan stays unit-testable
 * without pulling the http client.
 */
export const SEARCH_QUERY_ROOTS = {
  trakt: [Provider.Trakt, 'search'] as const,
  anilist: [Provider.AniList, 'search'] as const,
  // TMDB is a metadata source, not a provider, but its title search *is* the
  // Movies & TV search section post-detachment — tapped results must resolve
  // on the details screen exactly like tracker-sourced ones.
  tmdb: ['tmdb', 'search'] as const,
};

export const traktQueryKeys = {
  all: [Provider.Trakt] as const,
  /** The connected account itself — cached forever; disconnect purges the
   *  whole `['trakt']` root, so a reconnect as another user can't reuse it. */
  viewer: () => [...traktQueryKeys.all, 'viewer'] as const,
  watchedShows: () => [...traktQueryKeys.all, 'watched-shows'] as const,
  watchedMovies: () => [...traktQueryKeys.all, 'watched-movies'] as const,
  /** Prefix for every search entry — details/[id] scans this for cache hits.
   *  Shared root so `search-cache.ts`'s scan can't drift from this key. */
  searchRoot: () => [...SEARCH_QUERY_ROOTS.trakt],
  search: (query: string, limit: number) => [...traktQueryKeys.searchRoot(), query, limit] as const,
  seasons: (traktId: number) => [...traktQueryKeys.all, 'seasons', traktId] as const,
  showProgress: (traktId: number) => [...traktQueryKeys.all, 'show-progress', traktId] as const,
  images: (type: MediaType, traktId: number) =>
    [...traktQueryKeys.all, 'images', type, traktId] as const,
  item: (type: 'MOVIE' | 'TV' | undefined, traktId: number | null) =>
    [...traktQueryKeys.all, 'item', type, traktId] as const,
  /**
   * One `/calendars/my/*` window (plan 0030). The start date is part of the
   * key on purpose: it is the user's *local* today, so the cache rolls over at
   * local midnight instead of serving yesterday's week to whoever left the app
   * open overnight. `type` is Trakt's own calendar segment.
   */
  myCalendar: (type: 'shows' | 'movies' | 'streaming' | 'dvd', startDate: string, days: number) =>
    [...traktQueryKeys.myCalendarRoot(), type, startDate, days] as const,
  /**
   * Prefix over every `/calendars/my/*` window (plan 0031 KTD-5). A write path
   * cannot know the `startDate`/`days` the key above carries — they are
   * computed from the user's local today inside `calendarRange()`
   * (`up-next.ts`) — so naming a per-window key from an invalidation would be
   * a bug that silently refreshes nothing. Invalidate the prefix instead.
   */
  myCalendarRoot: () => [...traktQueryKeys.all, 'my-calendar'] as const,
  /**
   * Prefix over every watchlist read, whatever type/sort it was keyed by (plan
   * 0031 U11) — the same shape, and the same reason, as `myCalendarRoot()`: a
   * write path knows the item, never the sort the surface happened to request,
   * so an invalidation names the prefix.
   */
  watchlistRoot: () => [...traktQueryKeys.all, 'watchlist'] as const,
  watchlist: (
    type: 'all' | 'movies' | 'shows',
    sortBy: 'rank' | 'added' | 'released' | 'title',
    sortHow: 'asc' | 'desc',
  ) => [...traktQueryKeys.watchlistRoot(), type, sortBy, sortHow] as const,
};

export const simklQueryKeys = {
  all: [Provider.Simkl] as const,
  /** The all/all key distinguishes a whole-library snapshot from a single bucket. */
  allItems: (type?: SimklLibraryBucket, status?: SimklWatchStatus) =>
    [...simklQueryKeys.allItemsRoot(), type ?? 'all', status ?? 'all'] as const,
  /**
   * Prefix over every `allItems` filter — the write-side invalidation target
   * (plan 0031 KTD-5 precedent, like `traktQueryKeys.watchlistRoot`): a write
   * can't know which type/status filters a surface has cached, so it names
   * the prefix instead of guessing arguments.
   */
  allItemsRoot: () => [...simklQueryKeys.all, 'all-items'] as const,
  /** `/sync/activities` — the cheap delta signal that gates `allItems`
   *  refetches (plan 0034 KTD-5). */
  activities: () => [...simklQueryKeys.all, 'activities'] as const,
  calendar: (kind: SimklCalendarKind) => [...simklQueryKeys.all, 'calendar', kind] as const,
  trending: (kind: SimklTrendingKind, interval?: 'today' | 'week' | 'month') =>
    [...simklQueryKeys.all, 'trending', kind, interval ?? 'week'] as const,
  /** The connected account itself — cached forever; disconnect purges the
   *  whole `['simkl']` root, so a reconnect as another user can't reuse it. */
  userSettings: () => [...simklQueryKeys.all, 'user-settings'] as const,
  ratings: (lookup: SimklLookupParams | null) =>
    [...simklQueryKeys.all, 'ratings', lookup] as const,
};

export const letterboxdQueryKeys = {
  all: [Provider.Letterboxd] as const,
  film: (slug: string) => [...letterboxdQueryKeys.all, 'film', slug] as const,
  slug: (tmdbId: number) => [...letterboxdQueryKeys.all, 'slug', tmdbId] as const,
  filmWatchesRoot: () => [...letterboxdQueryKeys.all, 'film-watch'] as const,
  diaryRoot: () => [...letterboxdQueryKeys.all, 'diary'] as const,
  diary: (username: string) => [...letterboxdQueryKeys.diaryRoot(), username] as const,
  filmWatch: (username: string, item: NormalizedMediaItem) =>
    [
      ...letterboxdQueryKeys.filmWatchesRoot(),
      username,
      item.externalIds.letterboxd ?? null,
      item.externalIds.letterboxd == null ? (item.externalIds.tmdb ?? item.id) : null,
    ] as const,
  watchlist: (username: string) => [...letterboxdQueryKeys.all, 'watchlist', username] as const,
  /** The paginated View all grid. */
  watchlistPages: (username: string) =>
    [...letterboxdQueryKeys.all, 'watchlist-pages', username] as const,
  /** The member's public tag vocabulary, keyed by username. */
  tags: (username: string) => [...letterboxdQueryKeys.all, 'tags', username] as const,
  listLike: (username: string, owner: string, slug: string) =>
    [
      ...letterboxdQueryKeys.all,
      'list-like',
      username.toLowerCase(),
      owner.toLowerCase(),
      slug,
    ] as const,
  listsRoot: () => [...letterboxdQueryKeys.all, 'lists'] as const,
  lists: (username: string, kind: LetterboxdListKind) =>
    [...letterboxdQueryKeys.listsRoot(), username, kind] as const,
  listFilmsRoot: () => [...letterboxdQueryKeys.all, 'list-films'] as const,
  listFilms: (owner: string, slug: string) =>
    [...letterboxdQueryKeys.listFilmsRoot(), owner, slug] as const,
};

/**
 * Scope private Serializd keys to the username so a reconnect cannot reuse the previous
 * account's data.
 */
export const serializdQueryKeys = {
  all: [Provider.Serializd] as const,
  watchedShows: (username: string) =>
    [...serializdQueryKeys.all, 'watched-shows', username] as const,
  watchlist: (username: string) => [...serializdQueryKeys.all, 'watchlist', username] as const,
  trackingLists: (username: string) =>
    [...serializdQueryKeys.all, 'tracking-lists', username] as const,
  listsRoot: () => [...serializdQueryKeys.all, 'lists'] as const,
  lists: (username: string, kind: SerializdListKind) =>
    [...serializdQueryKeys.listsRoot(), username, kind] as const,
  listRoot: () => [...serializdQueryKeys.all, 'list'] as const,
  list: (username: string | null, id: string) =>
    [...serializdQueryKeys.listRoot(), username, id] as const,
  listLike: (username: string, id: string) =>
    [...serializdQueryKeys.all, 'list-like', username, id] as const,
  upcoming: (username: string) => [...serializdQueryKeys.all, 'upcoming', username] as const,
  diaryHead: (username: string) => [...serializdQueryKeys.all, 'diary-head', username] as const,
  tags: (username: string) => [...serializdQueryKeys.all, 'tags', username] as const,
  score: (tmdbId: number) => [...serializdQueryKeys.all, 'score', tmdbId] as const,
  seasonId: (tmdbId: number, season: number) =>
    [...serializdQueryKeys.all, 'season-id', tmdbId, season] as const,
};

export const hardcoverQueryKeys = {
  all: [Provider.Hardcover] as const,
  viewer: () => [...hardcoverQueryKeys.all, 'viewer'] as const,
  /** Every read of the viewer's library. A log or a reading-list write invalidates this prefix. */
  libraryRoot: () => [...hardcoverQueryKeys.all, 'library'] as const,
  bookEntry: (bookId: number) => [...hardcoverQueryKeys.libraryRoot(), 'entry', bookId] as const,
  shelves: () => [...hardcoverQueryKeys.libraryRoot(), 'shelves'] as const,
  reading: () => [...hardcoverQueryKeys.libraryRoot(), 'reading'] as const,
  searchRoot: () => [...hardcoverQueryKeys.all, 'search'] as const,
  search: (query: string) => [...hardcoverQueryKeys.searchRoot(), query] as const,
  bookSlug: (slug: string) => [...hardcoverQueryKeys.all, 'book-slug', slug] as const,
  books: (ids: readonly number[]) => [...hardcoverQueryKeys.all, 'books', ids] as const,
  author: (key: HardcoverAuthorKey) => [...hardcoverQueryKeys.all, 'author', key] as const,
  /** Every list index read. A list write invalidates this prefix. */
  listsRoot: () => [...hardcoverQueryKeys.all, 'lists'] as const,
  lists: (kind: HardcoverListKind) => [...hardcoverQueryKeys.listsRoot(), kind] as const,
  listRoot: () => [...hardcoverQueryKeys.all, 'list'] as const,
  list: (id: number) => [...hardcoverQueryKeys.listRoot(), id] as const,
  bookLists: (bookId: number) => [...hardcoverQueryKeys.listsRoot(), 'book', bookId] as const,
};

export const tmdbQueryKeys = {
  all: ['tmdb'] as const,
  personRoot: () => [...tmdbQueryKeys.all, 'person'] as const,
  person: (tmdbId: number) => [...tmdbQueryKeys.personRoot(), tmdbId] as const,
  personSearch: (name: string) => [...tmdbQueryKeys.all, 'person-search', name] as const,
  personByName: (name: string) => [...tmdbQueryKeys.all, 'person-by-name', name] as const,
  personByImdb: (imdbId: string) => [...tmdbQueryKeys.all, 'person-by-imdb', imdbId] as const,
  studioRoot: () => [...tmdbQueryKeys.all, 'studio'] as const,
  studio: (tmdbId: number) => [...tmdbQueryKeys.studioRoot(), tmdbId] as const,
  studioSearch: (name: string) => [...tmdbQueryKeys.all, 'studio-search', name] as const,
  /** Keyed by kind and id because TMDB numbers movies and TV in separate id spaces. */
  catalogue: (kind: 'movie' | 'tv', tmdbId: number) =>
    [...tmdbQueryKeys.all, 'catalogue', kind, tmdbId] as const,
  seasons: (tmdbId: number) => [...tmdbQueryKeys.all, 'seasons', tmdbId] as const,
  creditEpisodes: (creditId: string) =>
    [...tmdbQueryKeys.all, 'credit-episodes', creditId] as const,
  episode: (tmdbId: number, season: number, number: number) =>
    [...tmdbQueryKeys.all, 'episode', tmdbId, season, number] as const,
  search: (query: string) => [...SEARCH_QUERY_ROOTS.tmdb, query] as const,
};

export const anilistKeys = {
  all: [Provider.AniList] as const,
  viewer: () => [...anilistKeys.all, 'viewer'] as const,
  library: () => [...anilistKeys.all, 'library'] as const,
  /**
   * The same list read, cached with its airing info and list status intact
   * (plan 0019 U2). `currentAnime` is derived from *this* entry, so the feed
   * row keeps its plain `NormalizedMediaItem[]` contract while Up Next reads
   * the richer shape — one network request feeds both, now including the
   * PLANNING entries used by Calendar and recent premieres in Continue Watching.
   */
  currentAnimeEntries: () => [...anilistKeys.all, 'current-anime-entries'] as const,
  /**
   * The manga twin (plan 0117 M3): reading, rereading and planned manga in one
   * read, which Continue Reading and the reading list each slice by status.
   */
  currentMangaEntries: () => [...anilistKeys.all, 'current-manga-entries'] as const,
  reading: () => [...anilistKeys.currentMangaEntries(), 'reading'] as const,
  /**
   * Popular anime of one cour — keyed by season so a boundary crossing
   * refetches, and by format so the explorer's narrowing gets its own entry.
   * The home rows are `(cour, TV)` and `(cour, MOVIE)`; the explorer opened
   * from either shares its entry.
   */
  seasonalAnime: (window: AnimeSeasonWindow, format: AnimeFormatFilter = 'ALL') =>
    [...anilistKeys.all, 'seasonal-anime', window.season, window.year, format] as const,
  /** Prefix over every explorer wall — details/[id] scans this for cache hits. */
  seasonalAnimePagesRoot: () => [...anilistKeys.all, 'seasonal-anime-pages'] as const,
  /** The explorer's infinite pages of the same read — page 1 is seeded from the row's entry. */
  seasonalAnimePages: (window: AnimeSeasonWindow, format: AnimeFormatFilter) =>
    [...anilistKeys.seasonalAnimePagesRoot(), window.season, window.year, format] as const,
  anime: (mediaId: number) => [...anilistKeys.all, 'anime', mediaId] as const,
  /** The viewer's recorded state for one media — reconcile reads this (plan 0011). */
  entryState: (mediaId: number, revision: number) =>
    [...anilistKeys.all, 'entry-state', mediaId, revision] as const,
  relations: (mediaId: number) => [...anilistKeys.all, 'relations', mediaId] as const,
  /** Prefix over every search entry — details/[id] scans this for cache hits
   *  (the only route a manga result can resolve through). Shared root so the
   *  scan in `search-cache.ts` can't drift from the key built here. */
  searchRoot: () => [...SEARCH_QUERY_ROOTS.anilist],
  search: (query: string, limit: number, type: 'ANIME' | 'MANGA') =>
    [...anilistKeys.searchRoot(), query, limit, type] as const,
  staff: (id: number) => [...anilistKeys.all, 'staff', id] as const,
  staffSearch: (query: string) => [...anilistKeys.all, 'staff-search', query] as const,
  staffId: (name: string) => [...anilistKeys.all, 'staff-id', name] as const,
  studioId: (name: string) => [...anilistKeys.all, 'studio-id', name] as const,
};

/** Which source answers a mapping read. A change of credentials can change the answer. */
export type SimklVia = typeof Provider.Simkl | 'public';
export type IdentityLookupVia = typeof Provider.Trakt | SimklVia;
export type MovieSearchVia = typeof Provider.Trakt | 'tmdb' | 'none';
/** A token can be saved mid-session. */
export type TmdbVia = 'tmdb' | 'none';
export type SeasonLayoutVia = 'tmdb+trakt' | 'tmdb' | typeof Provider.Trakt | 'none';

export const mappingQueryKeys = {
  anizip: (lookup: AniZipLookup) => ['mapping', 'anizip', lookup] as const,
  anizipEpisodes: (anilistId: number) => ['mapping', 'anilist-episodes', anilistId] as const,
  anizipSoleMinutes: (anilistId: number) => ['mapping', 'anizip-sole-minutes', anilistId] as const,
  seasonLayout: (tmdbId: number | null, traktId: number | null, via: SeasonLayoutVia) =>
    ['mapping', 'season-layout', tmdbId, traktId, via] as const,
  traktLookup: (source: string, id: number | string, kind: string, via: IdentityLookupVia) =>
    ['mapping', 'trakt-lookup', source, id, kind, via] as const,
  traktSearch: (title: string, year: number | undefined, via: MovieSearchVia) =>
    ['mapping', 'trakt-search', title, year ?? 'any', via] as const,
  tmdbFind: (tvdbId: number, via: TmdbVia) => ['mapping', 'tmdb-find', tvdbId, via] as const,
  tmdbSeasons: (tmdbId: number, via: TmdbVia) => ['mapping', 'tmdb-seasons', tmdbId, via] as const,
  tmdbImdbFind: (imdbId: string, via: TmdbVia) =>
    ['mapping', 'tmdb-imdb-find', imdbId, via] as const,
  tmdbMovieSearch: (title: string, year: number | undefined, via: TmdbVia) =>
    ['mapping', 'tmdb-movie-search', title, year ?? 'any', via] as const,
  tmdbAnimeSearch: (anilistId: number, via: TmdbVia) =>
    ['mapping', 'tmdb-anime-search', anilistId, via] as const,
  simklLookup: (params: SimklLookupParams, via: SimklVia) =>
    ['mapping', 'simkl-lookup', params, via] as const,
  simklItem: (simklId: number) => ['mapping', 'simkl-item', simklId] as const,
  simklEpisodes: (simklId: number) => ['mapping', 'simkl-episodes', simklId] as const,
  alignment: (anilistId: number, through: number, simklId: number) =>
    ['mapping', 'alignment', anilistId, through, simklId] as const,
  anilistFilmSearch: (title: string, year: number | undefined) =>
    ['mapping', 'anilist-film-search', title, year ?? 'any'] as const,
  anilistTitleSearch: (type: string, title: string, year: number | undefined) =>
    ['mapping', 'anilist-title-search', type, title, year ?? 'any'] as const,
  anilistSchedule: (anilistId: number) => ['mapping', 'anilist-schedule', anilistId] as const,
  anilistNeighbours: (anilistId: number) => ['mapping', 'anilist-neighbours', anilistId] as const,
};

export const mediaDetailsKeys = {
  all: ['media-details'] as const,
  details: (item: NormalizedMediaItem | undefined, hasTmdb: boolean) =>
    [
      ...mediaDetailsKeys.all,
      // The item's own id keeps two id-less films (Letterboxd slugs, all
      // externalIds null) from colliding on one cache entry — otherwise a
      // title-resolved TMDB record would leak between them.
      item?.id ?? 'none',
      item?.type ?? 'none',
      item?.isFilm === true,
      item?.tmdbTvVariant ?? null,
      // Enrichment that discovers a new id refetches instead of serving the
      // pre-enrichment result forever. With a TMDB id and token, TMDB answers
      // and the other ids only feed its failover, so a Trakt id arriving after
      // the screen mounts doesn't refetch and re-suspend the credits.
      item?.externalIds.tmdb ?? null,
      ...(item?.externalIds.tmdb != null && hasTmdb
        ? []
        : [item?.externalIds.trakt ?? null, item?.externalIds.anilist ?? null]),
    ] as const,
};
