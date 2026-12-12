import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';

import { mergeCatalogueMetadata } from '@/lib/providers/merge-metadata';
import { providersForFeed } from '@/lib/providers/routing';
import type {
  SimklCalendarEntry,
  SimklLibraryEntry,
  SimklNextToWatch,
} from '@/lib/providers/simkl/normalize';
import { getMediaCatalogue } from '@/lib/providers/tmdb/reads';
import type { TraktCalendarRelease } from '@/lib/providers/trakt/normalize';
import {
  getMyMoviesCalendar,
  getMyShowsCalendar,
  getMyStreamingCalendar,
  getWatchedShows,
  traktCalendarRange,
} from '@/lib/providers/trakt/reads';
import { Provider, type ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import type { ShinobuEnv } from '@/lib/core/env';
import { cachedAniZipIds, cachedTmdbMovieIdByTitle } from '@/lib/core/mapping';
import { tmdbQueryKeys, traktQueryKeys } from '@/lib/core/query-keys';
import {
  anilistCurrentAnimeRead,
  letterboxdWatchlistRead,
  simklCalendarRead,
  simklLibrary,
  traktShowProgressRead,
} from '@/lib/core/reads';
import { gather, none, settle, type Gather, type ProviderContribution } from '@/lib/core/settle';
import { selectUpNextPool, UP_NEXT_WINDOW_DAYS, withinPremiereWindow } from './compute';
import { letterboxdReleaseInputs } from './letterboxd-releases';
import type {
  AniListUpNextInput,
  CalendarUpNextInput,
  ProgressUpNextInput,
  ReleaseUpNextInput,
  UpNextInputs,
} from './types';

/** A film's release dates only move when a studio moves them. */
const CATALOGUE_STALE_MS = 15 * 60_000;

/**
 * Per-show progress moves only when the user logs something, and a log already
 * invalidates `showProgress(id)` explicitly — so between logs these reads ride
 * the cache instead of re-spending the pooled request budget on every home
 * mount (same reasoning as the feed's `CATALOGUE_STALE_MS`).
 */
const SHOW_PROGRESS_STALE_MS = 15 * 60_000;

const WATCHED_SHOWS_STALE_MS = 60_000;

/**
 * How many pooled progress requests are in flight at once. Bounded because the
 * pool is a fan of authed calls, not because any single one is slow — a burst
 * of 20 is exactly the shape rate limiters punish.
 */
const PROGRESS_CONCURRENCY = 4;

/** ani.zip lookups are cached forever, so this only bounds the cold burst. */
const MAPPING_CONCURRENCY = 4;

/** Settle Trakt progress per show. Report a provider error if they all fail. */
const traktInputs = Effect.fnUntraced(function* (
  env: ShinobuEnv,
): Effect.fn.Return<ProgressUpNextInput[], unknown> {
  const shows = yield* env.cache.getOrFetch({
    key: traktQueryKeys.watchedShows(),
    run: () => getWatchedShows(env.trakt),
    staleMs: WATCHED_SHOWS_STALE_MS,
  });

  let firstFailure: unknown;
  const results = yield* Effect.forEach(
    selectUpNextPool(shows),
    (item) =>
      showProgressInput(env, item).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            firstFailure ??= error;
            return null;
          }),
        ),
      ),
    { concurrency: PROGRESS_CONCURRENCY },
  );

  const inputs = results.filter((input): input is ProgressUpNextInput => input != null);
  if (inputs.length === 0 && firstFailure !== undefined) return yield* Effect.fail(firstFailure);
  return inputs;
});

const showProgressInput = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  item: NormalizedMediaItem,
): Effect.fn.Return<ProgressUpNextInput | null, unknown> {
  const traktId = item.externalIds.trakt;
  if (traktId == null) return null;
  const progress = yield* env.cache.getOrFetch({
    ...traktShowProgressRead(env, traktId),
    staleMs: SHOW_PROGRESS_STALE_MS,
  });
  // Behind-count from the same response: `aired` minus completed
  // keys — no extra request. Absent `aired` (pre-KTD4 cache) means
  // no count, not zero.
  const behind = progress.aired != null ? progress.aired - progress.watchedKeys.size : null;
  return {
    item,
    source: Provider.Trakt,
    ...(progress.nextEpisode != null ? { nextEpisode: progress.nextEpisode } : {}),
    ...(behind != null && behind > 0 ? { episodesBehind: behind } : {}),
  };
});

/**
 * A calendar answers for a whole week and only moves when a broadcaster does,
 * so this window keeps every Up Next mount off the wire. Staleness can't
 * outlive the day either way: the key carries the local start date (see
 * `traktQueryKeys.myCalendar`).
 */
const CALENDAR_STALE_MS = 15 * 60_000;

/**
 * The window every calendar read asks for, resolved here rather than left to
 * the read's own default so the cache key names exactly the range requested.
 */
function calendarRange() {
  return traktCalendarRange({ days: UP_NEXT_WINDOW_DAYS }, new Date());
}

/** One Trakt calendar read covers watched and watchlisted shows for the displayed window. */
const traktCalendarInputs = Effect.fnUntraced(function* (
  env: ShinobuEnv,
): Effect.fn.Return<CalendarUpNextInput[], unknown> {
  const range = calendarRange();
  const rows = yield* env.cache.getOrFetch({
    key: traktQueryKeys.myCalendar('shows', range.startDate, range.days),
    run: () => getMyShowsCalendar(env.trakt, range),
    staleMs: CALENDAR_STALE_MS,
  });
  // Tagged outside the read so the cache keeps holding the provider-shaped
  // rows (`TraktCalendarEpisode[]`) it always has — same idiom as the release
  // legs' `releaseInput` mapping.
  return rows.map((row) => ({ ...row, source: Provider.Trakt }));
});

/**
 * Theatrical and digital are two calendars because they are two events (R3) —
 * a film out in cinemas Friday and streaming next month is two rows with two
 * dates, not one row that moves. `/calendars/my/dvd` is deliberately not
 * requested: physical rows don't render in v1, so the call would buy nothing.
 */
const MOVIE_CALENDARS = [
  { type: 'movies', read: getMyMoviesCalendar },
  { type: 'streaming', read: getMyStreamingCalendar },
] as const;

type MovieCalendar = (typeof MOVIE_CALENDARS)[number];

/**
 * One movie calendar's rows as release inputs. Deliberately *one* calendar per
 * call so `upNextGather` can settle each separately (R7):
 * `/calendars/my/streaming` is the single path plan 0030 could not confirm
 * against an authed response (KTD-4's fallback), and folding it into the same try block as
 * `/calendars/my/movies` would let that one uncertain endpoint delete every
 * theatrical row too. A missing streaming row is a gap the fallback covers; the
 * theatrical rows disappearing with it is the section failing quietly.
 */
const traktReleaseInputs = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  calendar: MovieCalendar,
): Effect.fn.Return<ReleaseUpNextInput[], unknown> {
  const range = calendarRange();
  const rows = yield* env.cache.getOrFetch({
    key: traktQueryKeys.myCalendar(calendar.type, range.startDate, range.days),
    run: () => calendar.read(env.trakt, range),
    staleMs: CALENDAR_STALE_MS,
  });
  return rows.map(releaseInput);
});

function releaseInput(release: TraktCalendarRelease): ReleaseUpNextInput {
  return {
    item: release.item,
    kind: release.kind,
    date: release.date,
    source: Provider.Trakt,
  };
}

/**
 * Aired-but-unwatched count from the snapshot's own fields (`total - notAired
 * - watched`), or null when the counts are absent — the arithmetic both the
 * aired-by-count gate and the behind badge read.
 */
function simklEpisodesBehind(entry: SimklLibraryEntry): number | null {
  const total = entry.item.totalEpisodes;
  const notAired = entry.notAiredEpisodes;
  if (total == null || notAired == null) return null;
  return total - notAired - entry.item.currentProgress;
}

/**
 * Whether the entry's own counts prove its `nextToWatch` pointer aired: the
 * user has watched fewer episodes than have aired, so the next unwatched one
 * is out by arithmetic — no instant needed. This is the null-date pointer's
 * only path to "aired": a caught-up show whose undated next episode is
 * genuinely in the future computes behind 0 here and stays excluded, exactly
 * like Trakt's null-instant rule.
 */
function simklAiredByCount(entry: SimklLibraryEntry): boolean {
  return (simklEpisodesBehind(entry) ?? 0) > 0;
}

/** When the progress snapshot has no next pointer, use the aired calendar entry. */
function calendarPointer(
  entry: SimklLibraryEntry,
  airingsByShow: ReadonlyMap<number, SimklCalendarEntry[]>,
): SimklNextToWatch | undefined {
  const simklId = entry.item.externalIds.simkl;
  const airings = simklId == null ? [] : (airingsByShow.get(simklId) ?? []);
  const [next] = airings
    .filter(
      (airing) =>
        airing.episode != null &&
        // Simkl's own pointer never names a special.
        airing.episode.season !== 0 &&
        // Anime airings are seasonless; the snapshot files them under season 1.
        !entry.watchedKeys.has(`${airing.episode.season ?? 1}-${airing.episode.number}`),
    )
    .sort(
      (a, b) => a.date.localeCompare(b.date) || (a.episode?.number ?? 0) - (b.episode?.number ?? 0),
    );
  if (next?.episode == null) return undefined;
  return {
    ...(next.episode.season != null ? { season: next.episode.season } : {}),
    episode: next.episode.number,
    ...(next.episode.title != null ? { title: next.episode.title } : {}),
    date: next.date,
  };
}

function simklProgressInput(
  entry: SimklLibraryEntry,
  airingsByShow: ReadonlyMap<number, SimklCalendarEntry[]>,
): ProgressUpNextInput {
  const next = entry.nextToWatch ?? calendarPointer(entry, airingsByShow);
  if (next == null) return { item: entry.item, source: Provider.Simkl };
  const behind = simklEpisodesBehind(entry);
  return {
    item: entry.item,
    source: Provider.Simkl,
    nextEpisode: {
      ...(next.season != null ? { season: next.season } : {}),
      number: next.episode,
      ...(next.title != null ? { title: next.title } : {}),
      // The `next_watch_info` air instant verbatim, or null when Simkl has
      // none — never a reformatted or guessed date (the has-aired contract).
      firstAired: next.date,
    },
    ...(next.date == null && simklAiredByCount(entry) ? { nextEpisodeAiredByCount: true } : {}),
    ...(behind != null && behind > 0 ? { episodesBehind: behind } : {}),
  };
}

/**
 * Whether a `plantowatch` row has actually been **started** — the gate on the
 * parked half below. Simkl's plan-to-watch bucket is the watchlist, so an
 * un-started row there is something the user has decided to watch, not
 * something waiting one tap away; admitting the whole bucket would pour the
 * backlog into Continue Watching, which is exactly what `anilistEntry`'s
 * PLANNING gate exists to prevent on the other provider. A non-zero progress is
 * the one thing that distinguishes the two, and it is the same fact the details
 * screen renders as "10 / 20 episodes".
 */
function startedInSimkl(entry: SimklLibraryEntry): boolean {
  return entry.item.currentProgress > 0;
}

/** A pre-release watchlist entry can surface its premiere even before the first watch. */
function recentlyReleased(entry: SimklLibraryEntry, now: Date): boolean {
  return withinPremiereWindow(entry.nextToWatch?.date, now);
}

/** Simkl supplies next-episode pointers with air times in one library snapshot. */
const simklInputs = Effect.fnUntraced(function* (
  env: ShinobuEnv,
): Effect.fn.Return<ProgressUpNextInput[], unknown> {
  const [watching, parked] = yield* Effect.all(
    [
      simklLibrary(env, { status: 'watching' }),
      // Swallowed, not hidden: the calendar and releases legs read this same
      // snapshot and settle their own failure into `errors`, so the outage still
      // reaches the user — it just doesn't take `watching`'s rows down with it.
      simklLibrary(env, { status: 'plantowatch' }).pipe(Effect.catch(() => Effect.succeed(null))),
    ],
    { concurrency: 'unbounded' },
  );
  const now = new Date();
  const parkedEntries =
    parked == null
      ? []
      : [...parked.shows, ...parked.anime].filter(
          (entry) => startedInSimkl(entry) || recentlyReleased(entry, now),
        );
  const entries = [...watching.shows, ...watching.anime, ...parkedEntries];
  const airings = entries.some((entry) => entry.nextToWatch == null)
    ? yield* simklEpisodeCalendar(env).pipe(Effect.catch(() => Effect.succeed([])))
    : [];
  const airingsByShow = new Map<number, SimklCalendarEntry[]>();
  for (const airing of airings) {
    const bucket = airingsByShow.get(airing.simklId);
    if (bucket == null) airingsByShow.set(airing.simklId, [airing]);
    else bucket.push(airing);
  }
  return entries.map((entry) => simklProgressInput(entry, airingsByShow));
});

/** The rolling tv and anime episode files, as one list. */
function simklEpisodeCalendar(env: ShinobuEnv): Effect.Effect<SimklCalendarEntry[], unknown> {
  return Effect.map(
    Effect.all(
      [
        env.cache.getOrFetch(simklCalendarRead(env, 'tv')),
        env.cache.getOrFetch(simklCalendarRead(env, 'anime')),
      ],
      { concurrency: 'unbounded' },
    ),
    (files) => files.flat(),
  );
}

/** Combine watching and plan-to-watch ids for Simkl's client-side calendar. */
const simklTrackedItems = Effect.fnUntraced(function* (env: ShinobuEnv) {
  const libraries = yield* Effect.all(
    // Planned first so a watching row wins the (theoretical) collision — its
    // `lastUpdated` is the fresher of the two.
    [simklLibrary(env, { status: 'plantowatch' }), simklLibrary(env, { status: 'watching' })],
    { concurrency: 'unbounded' },
  );
  const episodes = new Map<number, NormalizedMediaItem>();
  const movies = new Map<number, NormalizedMediaItem>();
  for (const library of libraries) {
    for (const entry of [...library.shows, ...library.anime]) {
      const simklId = entry.item.externalIds.simkl;
      if (simklId != null) episodes.set(simklId, entry.item);
    }
    for (const entry of library.movies) {
      const simklId = entry.item.externalIds.simkl;
      if (simklId != null) movies.set(simklId, entry.item);
    }
  }
  return { episodes, movies };
});

/** The file's rows beside the tracked items. With nothing tracked it answers early and hides the file's failure. */
const trackedCalendar = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  kind: 'episodes' | 'movies',
  file: Effect.Effect<SimklCalendarEntry[], unknown>,
) {
  const reading = yield* Effect.forkChild(file, { startImmediately: true });
  const tracked = yield* simklTrackedItems(env);
  const items = tracked[kind];
  return { items, rows: items.size === 0 ? [] : yield* Fiber.join(reading) };
});

/**
 * Calendar's Simkl half (KTD-4): the rolling tv + anime CDN files intersected
 * client-side with the user's tracked ids — there is no server-side "my
 * calendar" on Simkl. An entry for a show the user doesn't track contributes
 * nothing, which is the entire intersection contract; a tracked show absent
 * from the files degrades to whatever the progress leg states (never hidden).
 * Air instants are the files' UTC `date` fields **verbatim** — `hasAired`
 * compares instants, so no localization happens here.
 */
const simklCalendarInputs = Effect.fnUntraced(function* (
  env: ShinobuEnv,
): Effect.fn.Return<CalendarUpNextInput[], unknown> {
  const { items, rows } = yield* trackedCalendar(env, 'episodes', simklEpisodeCalendar(env));
  return rows.flatMap((entry): CalendarUpNextInput[] => {
    const item = items.get(entry.simklId);
    if (item == null || entry.episode == null) return [];
    return [
      {
        item,
        source: Provider.Simkl,
        episode: {
          ...(entry.episode.season != null ? { season: entry.episode.season } : {}),
          number: entry.episode.number,
          ...(entry.episode.title != null ? { title: entry.episode.title } : {}),
          firstAired: entry.date,
        },
        ...(entry.finaleType != null ? { finale: entry.finaleType } : {}),
      },
    ];
  });
});

/** Intersect Simkl's rolling movie-release file with the member's tracked movies. */
const simklReleaseInputs = Effect.fnUntraced(function* (
  env: ShinobuEnv,
): Effect.fn.Return<ReleaseUpNextInput[], unknown> {
  const { items, rows } = yield* trackedCalendar(
    env,
    'movies',
    env.cache.getOrFetch(simklCalendarRead(env, 'movie_release')),
  );
  return rows.flatMap((entry): ReleaseUpNextInput[] => {
    const item = items.get(entry.simklId);
    if (item == null) return [];
    return [
      {
        item,
        kind: 'theatrical',
        date: entry.date.slice(0, 10),
        source: Provider.Simkl,
      },
    ];
  });
});

/**
 * AniList half: one widened list request (U2), plus — only when a tracker
 * (Trakt or Simkl) is also connected, since dedupe is the sole consumer — a
 * bounded ani.zip lookup per pool anime to learn its TMDB id (R5). Every
 * lookup is forever-cached and degrades to "no id", which just leaves a
 * duplicate card standing.
 */
/**
 * Map only AniList entries that can produce a card, keeping the fan-out bounded on large
 * plan-to-watch lists.
 */
function worthMapping(entry: AniListUpNextInput, now: Date): boolean {
  return (
    entry.status !== 'PLANNING' ||
    entry.nextAiring != null ||
    withinPremiereWindow(entry.firstAired, now)
  );
}

const anilistInputs = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  needsTmdbIds: boolean,
): Effect.fn.Return<AniListUpNextInput[], unknown> {
  const entries = yield* env.cache.getOrFetch(anilistCurrentAnimeRead(env));
  if (!needsTmdbIds) return entries;
  const now = new Date();
  const resolved = yield* Effect.forEach(
    entries.filter((entry) => worthMapping(entry, now)),
    (entry) => withMappedIds(env, entry),
    { concurrency: MAPPING_CONCURRENCY },
  );
  return [...resolved, ...entries.filter((entry) => !worthMapping(entry, now))];
});

const withMappedIds = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  entry: AniListUpNextInput,
): Effect.fn.Return<AniListUpNextInput> {
  const known = entry.item.externalIds.tmdb;
  if (known != null) return { ...entry, tmdbId: known };
  const anilistId = entry.item.externalIds.anilist;
  if (anilistId == null) return entry;
  const mapped = yield* cachedAniZipIds(env, { anilistId });
  if (mapped == null) return entry;
  // Every mapped id rides along, not just TMDB: Simkl's anime calendar
  // often states tvdb/imdb/mal but no tmdb, and the cross-provider
  // dedupe (plan 0034 U9.5) joins on any shared identity key.
  return {
    ...entry,
    ...(mapped.tmdb != null ? { tmdbId: mapped.tmdb } : {}),
    item: {
      ...entry.item,
      externalIds: {
        ...entry.item.externalIds,
        ...(mapped.tmdb != null ? { tmdb: mapped.tmdb } : {}),
        ...(mapped.tvdb != null ? { tvdb: mapped.tvdb } : {}),
        ...(mapped.imdb != null ? { imdb: mapped.imdb } : {}),
      },
    },
  };
});

/**
 * Resolve watchlist films by title and year, then read TMDB release dates. The year gate keeps
 * a same-title film from supplying the wrong releases.
 */
const resolveWatchlistFilm = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  film: NormalizedMediaItem,
): Effect.fn.Return<NormalizedMediaItem | null, unknown> {
  const tmdbId =
    film.externalIds.tmdb ??
    (yield* cachedTmdbMovieIdByTitle(env, { title: film.title, year: film.year }));
  if (tmdbId == null) return null;
  const { catalogue } = yield* env.cache.getOrFetch({
    key: tmdbQueryKeys.catalogue('movie', tmdbId),
    run: () => getMediaCatalogue(env.tmdb, { kind: 'movie', tmdbId }),
    staleMs: CATALOGUE_STALE_MS,
  });
  return mergeCatalogueMetadata(film, catalogue);
});

/**
 * Resolve only the newest Letterboxd watchlist page, filtering by year and capping the fan-out
 * before requesting metadata.
 */
const letterboxdInputs = Effect.fnUntraced(function* (
  env: ShinobuEnv,
): Effect.fn.Return<ReleaseUpNextInput[], unknown> {
  const username = env.letterboxd.username ?? '';
  if (username === '' || env.tmdb.token === '') return [];
  const films = yield* env.cache.getOrFetch(letterboxdWatchlistRead(env, username));
  return yield* letterboxdReleaseInputs(films, new Date(), (film) =>
    resolveWatchlistFilm(env, film),
  );
});

type UpNextLegs = [
  ProviderContribution<ProgressUpNextInput>,
  ProviderContribution<CalendarUpNextInput>,
  ProviderContribution<ReleaseUpNextInput>,
  ProviderContribution<ReleaseUpNextInput>,
  ProviderContribution<ProgressUpNextInput>,
  ProviderContribution<CalendarUpNextInput>,
  ProviderContribution<ReleaseUpNextInput>,
  ProviderContribution<ReleaseUpNextInput>,
  ProviderContribution<AniListUpNextInput>,
];

/** Every source of Up Next. Provider reads settle independently, so an outage leaves other sections available. */
export function upNextGather(
  env: ShinobuEnv,
  connected: readonly ProviderId[],
): Gather<UpNextLegs, UpNextInputs> {
  const feedProviders = providersForFeed(connected);
  const wantsTrakt = feedProviders.includes(Provider.Trakt);
  const wantsSimkl = feedProviders.includes(Provider.Simkl);
  const wantsAniList = feedProviders.includes(Provider.AniList);
  const wantsLetterboxd = feedProviders.includes(Provider.Letterboxd);
  const [movies, streaming] = MOVIE_CALENDARS;

  return {
    legs: [
      wantsTrakt ? settle(Provider.Trakt, traktInputs(env)) : none(),
      wantsTrakt ? settle(Provider.Trakt, traktCalendarInputs(env)) : none(),
      wantsTrakt ? settle(Provider.Trakt, traktReleaseInputs(env, movies)) : none(),
      wantsTrakt ? settle(Provider.Trakt, traktReleaseInputs(env, streaming)) : none(),
      wantsSimkl ? settle(Provider.Simkl, simklInputs(env)) : none(),
      wantsSimkl ? settle(Provider.Simkl, simklCalendarInputs(env)) : none(),
      wantsSimkl ? settle(Provider.Simkl, simklReleaseInputs(env)) : none(),
      wantsLetterboxd ? settle(Provider.Letterboxd, letterboxdInputs(env)) : none(),
      wantsAniList
        ? settle(Provider.AniList, anilistInputs(env, wantsTrakt || wantsSimkl))
        : none(),
    ],
    merge: (legs) => {
      const [
        trakt,
        traktCalendar,
        traktMovies,
        traktStreaming,
        simklProgress,
        simklCalendar,
        simklReleases,
        letterboxd,
        anilist,
      ] = legs.map((leg) => leg ?? { inputs: [], errors: [] }) as {
        [K in keyof typeof legs]: NonNullable<(typeof legs)[K]>;
      };
      return {
        progress: [...trakt.inputs, ...simklProgress.inputs],
        calendar: [...traktCalendar.inputs, ...simklCalendar.inputs],
        // Merge by release kind so multiple providers can describe the same film without
        // merging distinct theater and digital releases.
        releases: [
          ...simklReleases.inputs,
          ...traktMovies.inputs,
          ...traktStreaming.inputs,
          ...letterboxd.inputs,
        ],
        anilist: anilist.inputs,
        errors: [
          ...trakt.errors,
          ...traktCalendar.errors,
          ...traktMovies.errors,
          ...traktStreaming.errors,
          ...simklProgress.errors,
          ...simklCalendar.errors,
          ...simklReleases.errors,
          ...letterboxd.errors,
          ...anilist.errors,
        ],
      };
    },
    worthShowing: (partial) =>
      partial.progress.length +
        partial.calendar.length +
        partial.releases.length +
        partial.anilist.length >
      0,
  };
}

/** The raw inputs of `computeUpNext`, from every connected provider. */
export function upNextInputs(
  env: ShinobuEnv,
  connected: readonly ProviderId[],
): Effect.Effect<UpNextInputs> {
  return gather(upNextGather(env, connected));
}

export const NO_UP_NEXT_INPUTS: UpNextInputs = {
  progress: [],
  calendar: [],
  releases: [],
  anilist: [],
  errors: [],
};
