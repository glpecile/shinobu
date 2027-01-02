import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import { Provider } from '@/lib/providers/types';
import type { AniListEpisodeSchedule } from '@/lib/providers/anilist/episodes';
import type { NormalizedMediaItem, NormalizedRating } from '@/types/media';
import { ProviderDecodeError, type ProviderError } from '@/lib/providers/errors';
import { SIMKL_CDN_BASE_URL } from './config';
import type { SimklDeps } from './deps';
import { simklAuthedHttp } from './session';
import { simklHttp } from './http';
import {
  normalizeActivities,
  normalizeAllItems,
  normalizeCalendarFile,
  normalizeRatings,
  normalizeSearchIdMatch,
  normalizeTrendingItem,
  normalizeUserSettings,
  type SimklActivities,
  type SimklActivitiesRaw,
  type SimklAllItemsResponse,
  type SimklCalendarEntry,
  type SimklCalendarFile,
  type SimklLibrary,
  type SimklLibraryBucket,
  type SimklRatingsRaw,
  type SimklSearchIdMatch,
  type SimklTrendingItem,
  type SimklTrendingKind,
  type SimklUserSettings,
  type SimklUserSettingsRaw,
  type SimklWatchStatus,
} from './normalize';

const provider = Provider.Simkl;

/**
 * Docs (api.simkl.org get-all-items, verified 2026-07-31): `/sync/all-items`
 * returns the entire filtered library in one response — **no pagination
 * headers exist**. This guard is the assert half of assert-and-degrade: if
 * Simkl ever starts paginating, reading page 1 as "the whole library" would
 * silently corrupt every downstream merge, so the read fails loudly instead.
 */
const PAGINATION_HEADERS = [
  'x-pagination-page',
  'x-pagination-limit',
  'x-pagination-page-count',
  'x-pagination-item-count',
];

function fullSnapshotGuard(headers: Headers): ProviderError | undefined {
  const found = PAGINATION_HEADERS.find((header) => headers.has(header));
  if (found == null) return undefined;
  return new ProviderDecodeError({
    provider,
    detail: `/sync/all-items answered with ${found} — the un-paginated full-snapshot assumption (plan 0034 U3) no longer holds; add paging before trusting this read`,
  });
}

export interface SimklAllItemsParams {
  type?: SimklLibraryBucket;
  status?: SimklWatchStatus;
}

/**
 * The user's whole Simkl library as one snapshot: per-item `status`, watched
 * counts, per-episode watched instants (`episode_watched_at=yes`), and the
 * next-to-watch pointer *with its air instant* (`next_watch_info=yes` — the
 * bare `next_to_watch` field is only an "S##E##" string). Do not poll this on
 * a timer: `getLastActivities` is the cheap delta signal (KTD-5); the query
 * layer refetches this only when it moves.
 */
export function getAllItems(
  deps: SimklDeps,
  params: SimklAllItemsParams = {},
): Effect.Effect<SimklLibrary, ProviderError> {
  // Simkl's path grammar puts status *after* type — a status-only filter
  // rides the `all` type segment the API defines for exactly this.
  const segments =
    params.type != null
      ? `/${params.type}${params.status != null ? `/${params.status}` : ''}`
      : params.status != null
        ? `/all/${params.status}`
        : '';
  return Effect.gen(function* () {
    const raw = yield* simklAuthedHttp<SimklAllItemsResponse>(
      deps,
      `/sync/all-items${segments}?extended=full_anime_seasons&episode_watched_at=yes&next_watch_info=yes`,
      { inspectResponse: fullSnapshotGuard },
    );
    const now = yield* Clock.currentTimeMillis;
    // An empty library is `{}` — normalize tolerates the missing buckets.
    return normalizeAllItems(raw ?? {}, new Date(now).toISOString());
  });
}

/**
 * `/sync/activities` — the cache-invalidation signal (KTD-5). Poll this
 * cheaply; refetch `getAllItems` only when a bucket's timestamp moved.
 */
export function getLastActivities(deps: SimklDeps): Effect.Effect<SimklActivities, ProviderError> {
  return simklAuthedHttp<SimklActivitiesRaw>(deps, '/sync/activities').pipe(
    Effect.map(normalizeActivities),
  );
}

export type SimklCalendarKind = 'tv' | 'anime' | 'movie_release';

/**
 * The rolling ~34-day calendar file (yesterday + next 33 days) from the
 * public CDN — standard params only, **no Authorization** (it would be sent
 * to a third-party CDN host for nothing) and never a cache-busting param
 * (KTD-4: the file carries 5-hour cache headers; a varying param defeats
 * them). The file is ~1.5 MB — this effect just fetches; holding the parsed
 * result for a staleTime window is the query layer's job (U7/U8).
 */
export function getCalendar(
  deps: SimklDeps,
  kind: SimklCalendarKind,
): Effect.Effect<SimklCalendarEntry[], ProviderError> {
  return simklHttp<SimklCalendarFile>(deps, `/calendar/v2/${kind}.json`, {
    baseUrl: SIMKL_CDN_BASE_URL,
  }).pipe(Effect.map(normalizeCalendarFile));
}

/**
 * The monthly archive file — the fallback that dates a tracked show whose
 * next episode aired *before* the rolling window (catch-up viewing, the
 * common Up Next case — plan 0034 U3). Same CDN contract as `getCalendar`.
 */
export function getMonthlyCalendar(
  deps: SimklDeps,
  kind: SimklCalendarKind,
  year: number,
  month: number,
): Effect.Effect<SimklCalendarEntry[], ProviderError> {
  const paddedMonth = String(month).padStart(2, '0');
  return simklHttp<SimklCalendarFile>(deps, `/calendar/v2/${year}/${paddedMonth}/${kind}.json`, {
    baseUrl: SIMKL_CDN_BASE_URL,
  }).pipe(Effect.map(normalizeCalendarFile));
}

export interface SimklTrendingParams {
  /** `today` refreshes hourly, `week`/`month` daily. Defaults to `week`. */
  interval?: 'today' | 'week' | 'month';
}

/**
 * Simkl's Most Watched list for one kind — a public CDN file (verified
 * against api.simkl.org/api-reference/trending and live-probed 2026-07-31;
 * the API host has no trending endpoint), client params only, no user token.
 * This is what replaces Trakt's trending rows so the feed is never empty with
 * zero providers connected (R11).
 */
export function getTrending(
  deps: SimklDeps,
  kind: SimklTrendingKind,
  params: SimklTrendingParams = {},
): Effect.Effect<NormalizedMediaItem[], ProviderError> {
  const interval = params.interval ?? 'week';
  return Effect.gen(function* () {
    const raw = yield* simklHttp<SimklTrendingItem[]>(
      deps,
      `/discover/trending/${kind}/${interval}_100.json`,
      { baseUrl: SIMKL_CDN_BASE_URL },
    );
    const now = yield* Clock.currentTimeMillis;
    const nowIso = new Date(now).toISOString();
    return raw
      .map((item) => normalizeTrendingItem(item, kind, nowIso))
      .filter((item): item is NormalizedMediaItem => item != null);
  });
}

/**
 * The connected account's profile — the "connected as who" read (R6).
 * POST-shaped despite being a read: the docs say "historical reasons"
 * (api.simkl.org get-user-settings, verified 2026-07-31), so the queryFn
 * wiring in U5 must not assume GET.
 */
export function getUserSettings(deps: SimklDeps): Effect.Effect<SimklUserSettings, ProviderError> {
  return simklAuthedHttp<SimklUserSettingsRaw>(deps, '/users/settings', {
    method: 'POST',
  }).pipe(Effect.map(normalizeUserSettings));
}

export interface SimklLookupParams {
  /** Simkl's own id — how a cold `/details/simkl-<id>` resolves (verified live 2026-09-17). */
  simkl?: number;
  tmdb?: number;
  imdb?: string;
  tvdb?: number;
  mal?: number;
  anilist?: number;
  anidb?: number;
  /** Required by Simkl when looking up by `tmdb` (movie/show ids collide). */
  type?: 'movie' | 'show';
}

/**
 * `/search/id` — how a foreign id (TMDB/IMDB/MAL/AniList/TVDB/AniDB) acquires
 * its Simkl identity before a write routes (plan 0034 KTD-6). Needs a Simkl
 * session. An unknown id is a `200 []`, so an empty array — never
 * an error — means "Simkl doesn't index this".
 */
function lookupQuery(params: SimklLookupParams): URLSearchParams {
  const query = new URLSearchParams();
  // oxlint-disable-next-line shinobu/no-provider-literals -- Simkl's /search/id parameter names.
  for (const key of ['simkl', 'tmdb', 'imdb', 'tvdb', 'mal', 'anilist', 'anidb', 'type'] as const) {
    const value = params[key];
    if (value != null) query.set(key, String(value));
  }
  return query;
}

/**
 * The one id `/ratings` looks `item` up by, or null when it has none. An anime
 * cour goes by its own MAL/AniList entry, never the TMDB series it belongs to.
 * Otherwise TMDB first: the details screen merges ids in as they resolve, and
 * an id the item arrived with keeps the query key, and the chip, stable.
 */
export function ratingsLookup(
  item: Pick<NormalizedMediaItem, 'type' | 'isFilm' | 'externalIds'>,
): SimklLookupParams | null {
  const { simkl, imdb, mal, anilist, tmdb } = item.externalIds;
  if (item.type === 'ANIME' && mal != null) return { mal };
  if (item.type === 'ANIME' && anilist != null) return { anilist };
  if (tmdb != null)
    return { tmdb, type: item.type === 'MOVIE' || item.isFilm === true ? 'movie' : 'show' };
  if (simkl != null) return { simkl };
  if (imdb != null) return { imdb };
  return null;
}

/**
 * `/ratings` — Simkl's score and the IMDb or MAL score it mirrors, by any id
 * `/search/id` takes (probed 2026-10-25). Needs a Simkl session, and an
 * unknown id answers `200 null`. `ext` adds IMDb/MAL; MAL's rank rides in it.
 */
export function getRatings(
  deps: SimklDeps,
  params: SimklLookupParams,
): Effect.Effect<NormalizedRating[], ProviderError> {
  const query = lookupQuery(params);
  query.set('fields', 'simkl,ext');
  return simklAuthedHttp<SimklRatingsRaw | null>(deps, `/ratings?${query.toString()}`).pipe(
    Effect.map(normalizeRatings),
  );
}

export function lookupByExternalId(
  deps: SimklDeps,
  params: SimklLookupParams,
): Effect.Effect<NormalizedMediaItem[], ProviderError> {
  const query = lookupQuery(params);
  return Effect.gen(function* () {
    const raw = yield* simklAuthedHttp<SimklSearchIdMatch[]>(deps, `/search/id?${query.toString()}`);
    const now = yield* Clock.currentTimeMillis;
    const nowIso = new Date(now).toISOString();
    return raw
      .map((match) => normalizeSearchIdMatch(match, nowIso))
      .filter((item): item is NormalizedMediaItem => item != null);
  });
}

/**
 * One Simkl record with every id it links, by Simkl id, or null for an unknown
 * id. Needs no user token.
 */
export function getSimklItem(
  deps: SimklDeps,
  params: { simklId: number },
): Effect.Effect<NormalizedMediaItem | null, ProviderError> {
  return Effect.gen(function* () {
    const raw = yield* simklHttp<SimklSearchIdMatch | unknown[] | null>(
      deps,
      `/tv/${params.simklId}?extended=full`,
    );
    if (raw == null || Array.isArray(raw)) return null;
    const now = yield* Clock.currentTimeMillis;
    return normalizeSearchIdMatch(raw, new Date(now).toISOString());
  });
}

export interface SimklEpisodeRow {
  episode?: number | null;
  type?: string | null;
  date?: string | null;
}

/** `/anime/episodes/{id}`: a Simkl anime's episodes and specials. Needs no user token. */
export function getSimklAnimeEpisodes(
  deps: SimklDeps,
  params: { simklId: number },
): Effect.Effect<readonly SimklEpisodeRow[], ProviderError> {
  return simklHttp<SimklEpisodeRow[] | null>(deps, `/anime/episodes/${params.simklId}`).pipe(
    Effect.map((rows) => (Array.isArray(rows) ? rows : [])),
  );
}

/**
 * Whether Simkl numbers the regular episodes 1..n, as AniList does: no special
 * airs on or before episode 1. `false` when the list cannot show it.
 */
export function simklNumbersFromOne(rows: readonly SimklEpisodeRow[]): boolean {
  const first = rows.find((row) => row.type === 'episode' && row.episode === 1);
  const premiere = Date.parse(first?.date ?? '');
  if (!Number.isFinite(premiere)) return false;
  return rows.every((row) => {
    if (row.type === 'episode') return true;
    const day = Date.parse(row.date ?? '');
    return Number.isFinite(day) && day > premiere;
  });
}

const HOUR_MS = 3_600_000;

interface Dated {
  /** Null for a special. */
  episode: number | null;
  at: number;
}

function closestByDate(list: readonly Dated[], at: number): Dated[] {
  const near = list.filter((candidate) => Math.abs(candidate.at - at) <= 36 * HOUR_MS);
  const best = Math.min(...near.map((candidate) => Math.abs(candidate.at - at)));
  return near.filter((candidate) => Math.abs(candidate.at - at) - best < 6 * HOUR_MS);
}

function sameEpisodeByDate(
  simkl: readonly Dated[],
  anilist: readonly Dated[],
  number: number,
): boolean | undefined {
  const row = simkl.find(({ episode }) => episode === number);
  const airing = anilist.find(({ episode }) => episode === number);
  const rowAt = row?.at ?? Number.NaN;
  const airedAt = airing?.at ?? Number.NaN;
  const onSimkl = closestByDate(simkl, airedAt);
  const onAniList = closestByDate(anilist, rowAt);
  if (row != null && airing != null && onSimkl.includes(row) && onAniList.includes(airing)) {
    return onSimkl.length === 1 && onAniList.length === 1 ? true : undefined;
  }
  return (Number.isFinite(rowAt) && Number.isFinite(airedAt)) ||
    onSimkl.length > 0 ||
    onAniList.length > 0
    ? false
    : undefined;
}

/**
 * What shows that Simkl and AniList give a number to the same episode, or null. A number that
 * the air dates cannot settle is `inferred` when Simkl counts from one and no scheduled
 * episode disagrees.
 */
export function simklNumberEvidence(
  rows: readonly SimklEpisodeRow[],
  schedule: AniListEpisodeSchedule,
): (number: number) => 'air date' | 'inferred' | null {
  const simkl = rows.map(({ type, episode, date }) => ({
    episode: type === 'episode' ? (episode ?? null) : null,
    at: Date.parse(date ?? ''),
  }));
  const anilist = schedule.airing.map(({ episode, airingAt }) => ({
    episode,
    at: airingAt * 1000,
  }));
  let fromOne: boolean | undefined;
  return (number) => {
    const same = sameEpisodeByDate(simkl, anilist, number);
    if (same != null) return same ? 'air date' : null;
    fromOne ??=
      simklNumbersFromOne(rows) &&
      anilist.every(({ episode }) => sameEpisodeByDate(simkl, anilist, episode) !== false);
    return fromOne ? 'inferred' : null;
  };
}

/**
 * The last AniList episode of a same-day release that Simkl lists as one episode, or null.
 * `soleMinutes` is the length of that one episode on AniDB.
 */
export function simklCombinedRelease(
  rows: readonly SimklEpisodeRow[],
  { airing, episodes, duration }: AniListEpisodeSchedule,
  soleMinutes: number | null,
): number | null {
  const regular = rows.filter((row) => row.type === 'episode');
  if (regular.length !== 1 || regular[0].episode !== 1) return null;
  if (airing.length < 2 || airing.length !== episodes) return null;
  if (duration == null || soleMinutes == null) return null;
  if (soleMinutes < duration * (episodes - 0.5)) return null;
  const times = airing.map(({ airingAt }) => airingAt * 1000);
  const first = Math.min(...times);
  const sameDay = Math.max(...times) - first <= 12 * HOUR_MS;
  const onDate = Math.abs(Date.parse(regular[0].date ?? '') - first) <= 36 * HOUR_MS;
  return sameDay && onDate ? episodes : null;
}
