import type { QueryClient } from '@tanstack/react-query';

import { noonInstant } from '@/features/diary/edit-log';
import { pendingLogs } from '@/features/log-media/pending-logs';
import { currentPlatform } from '@/features/log-media/use-log-targets';
import { wasJustLogged } from '@/features/log-media/use-log-media';
import { enrichExternalIds } from '@/lib/core/enrich';
import type { CachedRead } from '@/lib/core/env';
import type { LogMediaVariables } from '@/lib/core/log/fan-out';
import { planLog, type LogWritePlan } from '@/lib/core/log/plan';
import { traktHasFilm } from '@/lib/core/log/reconcile';
import { cachedAlignment } from '@/lib/core/alignment';
import { cachedSeasonLayout, cachedTraktLookup } from '@/lib/core/mapping';
import {
  anilistEntryStateRead,
  letterboxdDiaryRead,
  serializdDiaryHeadRead,
  serializdSeasonIdRead,
  simklLibrary,
  traktShowProgressRead,
  traktWatchedMoviesRead,
} from '@/lib/core/reads';
import { sameProgressItem } from '@/lib/media-progress';
import type { AniListEntryState } from '@/lib/providers/anilist/reads';
import { hasLetterboxdUserscript } from '@/lib/providers/letterboxd/userscript-bridge';
import { canonicalEpisodes } from '@/lib/providers/mapping/alignment';
import { placeInLayout, type SeasonLayout } from '@/lib/providers/mapping/season-layout';
import { titleKey } from '@/lib/providers/pick-movie-match';
import { providersForWrite, resolveWriteTargets } from '@/lib/providers/routing';
import { serializdNextPage } from '@/lib/providers/serializd/diary';
import { isYearBasedSeason } from '@/lib/providers/serializd/season-id';
import { simklEpisodeState } from '@/lib/providers/simkl/episode-state';
import { findLibraryEntry, libraryEpisodeEntries } from '@/lib/providers/simkl/library';
import { simklEntryDropReason } from '@/lib/providers/simkl/writes';
import { WATCHED_MOVIES_CAP } from '@/lib/providers/trakt/reads';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { parseLocalInstant } from '@/lib/time/has-aired';
import { localDay } from '@/lib/time/relative-day';
import { appDeps, appEnv, runCore } from '@/state/env';
import { getSerializdUsername } from '@/state/session/serializd';
import type { NormalizedMediaItem } from '@/types/media';

import { serializdDiaryPageQuery, serializdWatchedShowsQuery } from './serializd';

export interface LogSource {
  provider: ProviderId;
  /** ISO instant, or a local `YYYY-MM-DD` day. */
  watchedAt: string;
}

/** A film or an episode that some providers have with a date and others do not have. */
export interface LogGap {
  /** Absent on a film. */
  episode?: { season: number; number: number };
  /** The episode's number on its AniList entry, when the item is that entry. */
  entryEpisode?: number;
  missing: ProviderId[];
  sources: LogSource[];
}

/** What one provider holds for a title. Keys are `season-number`, or `FILM`. */
export interface ProviderLogs {
  provider: ProviderId;
  dates: ReadonlyMap<string, string>;
  /** True only where the read proves that there is no log. `since` is the oldest source date. */
  lacks: (key: string, since: number) => boolean;
  /** AniList's episode count. It stores no date for an episode. */
  progress?: number;
}

const FILM = 'film';
const NO_DATES: ReadonlyMap<string, string> = new Map();
const never = () => false;

/** Provider propagation delay. */
const SETTLE_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

const instantOf = (watchedAt: string) => parseLocalInstant(watchedAt)?.getTime() ?? NaN;
const hasTime = (source: LogSource) => source.watchedAt.length > 10;
const isFilm = (item: NormalizedMediaItem) => item.type === 'MOVIE' || item.isFilm === true;
const keyOf = (episode: { season: number; number: number }) =>
  `${episode.season}-${episode.number}`;

function episodeOf(key: string) {
  const [season, number] = key.split('-').map(Number);
  return { season, number };
}

export function findLogGaps(
  logs: readonly ProviderLogs[],
  now: number,
): (LogGap & { key: string })[] {
  const keys = new Set(logs.flatMap(({ dates }) => [...dates.keys()]));
  return [...keys]
    .flatMap((key) => {
      const sources = logs
        .flatMap(({ provider, dates }) => {
          const watchedAt = dates.get(key);
          return watchedAt != null && instantOf(watchedAt) > DAY_MS
            ? [{ provider, watchedAt }]
            : [];
        })
        .sort((a, b) => Number(hasTime(b)) - Number(hasTime(a)));
      const instants = sources.map(({ watchedAt }) => instantOf(watchedAt));
      if (sources.length === 0 || Math.max(...instants) > now - SETTLE_MS) return [];
      const since = Math.min(...instants);
      const missing = logs
        .filter(({ dates, lacks }) => !dates.has(key) && lacks(key, since))
        .map(({ provider }) => provider);
      if (missing.length === 0) return [];
      return [{ key, sources, missing, ...(key === FILM ? {} : { episode: episodeOf(key) }) }];
    })
    .sort(
      (a, b) =>
        (a.episode?.season ?? 0) - (b.episode?.season ?? 0) ||
        (a.episode?.number ?? 0) - (b.episode?.number ?? 0),
    );
}

/** The providers whose dates disagree on some gap, as local days. */
export function conflictingSources(gaps: readonly LogGap[]): ProviderId[] {
  const providers = gaps
    .filter((gap) => new Set(gap.sources.map(sourceDay)).size > 1)
    .flatMap((gap) => gap.sources.map(({ provider }) => provider));
  return [...new Set(providers)];
}

/** The source to copy: `preferred` where it has this log, else the first one. */
export function sourceFor(gap: LogGap, preferred: ProviderId | undefined): LogSource {
  return gap.sources.find(({ provider }) => provider === preferred) ?? gap.sources[0];
}

export function sourceDay(source: LogSource): string {
  return localDay(parseLocalInstant(source.watchedAt) ?? new Date(NaN));
}

function sourceInstant(source: LogSource, now: Date): string {
  return hasTime(source)
    ? new Date(source.watchedAt).toISOString()
    : noonInstant(source.watchedAt, now);
}

const titlesOf = (item: NormalizedMediaItem) =>
  [item.title, ...Object.values(item.titles ?? {})].flatMap((title) =>
    title == null || title === '' ? [] : [titleKey(title)],
  );

/** Whether the list may hold this title under ids that did not match. */
function mayHold(list: readonly NormalizedMediaItem[], item: NormalizedMediaItem): boolean {
  const wanted = new Set(titlesOf(item));
  return list.some(
    (other) =>
      Object.entries(item.externalIds).some(
        ([key, id]) =>
          id != null && id === other.externalIds[key as keyof NormalizedMediaItem['externalIds']],
      ) ||
      ((item.year == null || other.year == null || Math.abs(item.year - other.year) <= 1) &&
        titlesOf(other).some((title) => wanted.has(title))),
  );
}

function hasCompletedWatch(entry: AniListEntryState['entry']): boolean {
  return (
    (entry?.repeat ?? 0) > 0 || Object.values(entry?.completedAt ?? {}).some((part) => part != null)
  );
}

function readWithin<A>(queryClient: QueryClient, read: CachedRead<A>, staleMs: number): Promise<A> {
  return runCore(appEnv(queryClient).cache.getOrFetch({ ...read, staleMs }));
}

interface ReadParams {
  queryClient: QueryClient;
  item: NormalizedMediaItem;
  staleTime: number;
}

/** A provider's logs of a film, or null when the read cannot tell. */
async function readFilm(
  { queryClient, item, staleTime }: ReadParams,
  provider: ProviderId,
): Promise<ProviderLogs | null> {
  const logged = (watchedAt: string | undefined): ProviderLogs => ({
    provider,
    dates: watchedAt == null || watchedAt === '' ? NO_DATES : new Map([[FILM, watchedAt]]),
    lacks: never,
  });
  const missing: ProviderLogs = { provider, dates: NO_DATES, lacks: () => true };
  const { trakt, tmdb, imdb, anilist, letterboxd } = item.externalIds;

  switch (provider) {
    case Provider.Trakt: {
      if (trakt == null && tmdb == null && imdb == null) return null;
      const films = await readWithin(
        queryClient,
        { ...traktWatchedMoviesRead(appDeps), detached: true },
        staleTime,
      );
      const film = films.find((watched) => traktHasFilm([watched], item));
      if (film != null) return logged(film.lastUpdated);
      return films.length >= WATCHED_MOVIES_CAP || mayHold(films, item) ? null : missing;
    }
    case Provider.Simkl: {
      const library = await runCore(simklLibrary(appEnv(queryClient), { staleMs: staleTime }));
      const entry = findLibraryEntry(library, { ...item, type: 'ANIME', isFilm: true });
      if (entry?.lastWatchedAt != null && entry.lastWatchedAt !== '')
        return logged(entry.lastWatchedAt);
      if (entry?.status === 'completed') return logged(undefined);
      if (entry != null)
        return entry.status === 'plantowatch' &&
          entry.item.currentProgress === 0 &&
          entry.watchedEpisodes.length === 0
          ? missing
          : null;
      const films = [...library.movies, ...library.anime].map((row) => row.item);
      return mayHold(films, item) ? null : missing;
    }
    case Provider.AniList: {
      if (anilist == null) return null;
      const { entry } = await aniListState(queryClient, anilist, staleTime);
      if (entry == null) return missing;
      if (entry.status === 'PLANNING')
        return entry.progress === 0 && !hasCompletedWatch(entry) ? missing : null;
      if (entry.status !== 'COMPLETED') return null;
      const { year, month, day } = entry.completedAt ?? {};
      return logged(
        year == null || month == null || day == null
          ? undefined
          : localDay(new Date(year, month - 1, day)),
      );
    }
    case Provider.Letterboxd: {
      const entries = await readWithin(queryClient, letterboxdDiaryRead(appDeps), staleTime);
      const days = entries
        .filter(
          ({ item: film }) =>
            (tmdb != null && film.externalIds.tmdb === tmdb) ||
            (letterboxd != null && film.externalIds.letterboxd === letterboxd),
        )
        .map(({ watchedAt }) => watchedAt)
        .sort();
      return logged(days.at(-1));
    }
    case Provider.Serializd:
    case Provider.Hardcover:
      return null;
  }
}

function aniListState(queryClient: QueryClient, mediaId: number, staleTime: number) {
  const read = anilistEntryStateRead(appEnv(queryClient), mediaId);
  return readWithin(queryClient, { ...read, detached: true }, staleTime);
}

interface SeriesParams extends ReadParams {
  /** Episode key to the number on the item's AniList entry. */
  entryNumbers: ReadonlyMap<string, number>;
  /** The oldest date of the other providers' logs. */
  since: number;
}

/** A provider's episode logs, or null when the read cannot tell. `holds` lists every logged key. */
async function readSeries(
  { queryClient, item, staleTime, entryNumbers, since }: SeriesParams,
  provider: ProviderId,
): Promise<(ProviderLogs & { holds: Iterable<string> }) | null> {
  const { trakt, tmdb, anilist } = item.externalIds;
  switch (provider) {
    case Provider.Trakt: {
      if (trakt == null) return null;
      const progress = await readWithin(
        queryClient,
        { ...traktShowProgressRead(appDeps, trakt), detached: true },
        staleTime,
      );
      const aired = new Set((progress.airedEpisodes ?? []).map(keyOf));
      return {
        provider,
        dates: new Map(Object.entries(progress.lastWatchedAt ?? {})),
        lacks: (key) => aired.has(key) && !progress.watchedKeys.has(key),
        holds: progress.watchedKeys,
      };
    }
    case Provider.Simkl: {
      const library = await runCore(simklLibrary(appEnv(queryClient), { staleMs: staleTime }));
      const entries = libraryEpisodeEntries(library, item);
      if (entries.length === 0) {
        const shows = [...library.shows, ...library.anime].map((row) => row.item);
        const cour = findLibraryEntry(library, { ...item, type: 'ANIME', isFilm: false });
        return cour != null || mayHold(shows, item)
          ? null
          : { provider, dates: NO_DATES, lacks: () => true, holds: [] };
      }
      const unplaced = entries.some(
        ({ item: row, watchedEpisodes }) =>
          (row.type === 'ANIME' && watchedEpisodes.some(({ canonical }) => canonical == null)) ||
          row.currentProgress > watchedEpisodes.length,
      );
      if (unplaced) return null;
      const state = simklEpisodeState(entries);
      const stopped = entries.some(({ status }) => status === 'hold' || status === 'dropped');
      return {
        provider,
        dates: new Map(
          state.watchedEpisodes.flatMap((episode) =>
            episode.watchedAt == null ? [] : [[keyOf(episode), episode.watchedAt] as const],
          ),
        ),
        lacks: (key) =>
          !stopped &&
          !state.completedAll &&
          !state.completedSeasons.has(episodeOf(key).season) &&
          !state.watchedKeys.has(key),
        holds: state.watchedKeys,
      };
    }
    case Provider.AniList: {
      if (anilist == null) return null;
      const { entry } = await aniListState(queryClient, anilist, staleTime);
      const open =
        !hasCompletedWatch(entry) &&
        (entry == null || entry.status === 'PLANNING' || entry.status === 'CURRENT');
      const progress = entry?.progress ?? 0;
      return {
        provider,
        dates: NO_DATES,
        lacks: (key) => open && (entryNumbers.get(key) ?? 0) > progress,
        progress,
        holds: [],
      };
    }
    case Provider.Serializd: {
      const username = getSerializdUsername();
      if (tmdb == null || username == null) return null;
      const diary = await readSerializdDiary({ queryClient, username, tmdb, staleTime, since });
      const watched = await queryClient.fetchQuery({
        ...serializdWatchedShowsQuery(username),
        staleTime,
      });
      const listed = watched.some((show) => show.item.externalIds.tmdb === tmdb);
      const dates = new Map<string, string>();
      const seasons = new Set<number>();
      for (const { season, episodes, watchedAt } of diary.entries) {
        if (season == null) return null;
        if (episodes == null || episodes.length === 0) seasons.add(season);
        for (const number of episodes ?? []) {
          const key = keyOf({ season, number });
          const known = dates.get(key);
          if (known == null || instantOf(watchedAt) > instantOf(known)) dates.set(key, watchedAt);
        }
      }
      return {
        provider,
        dates,
        lacks: (key) => {
          const { season } = episodeOf(key);
          return (
            !listed &&
            diary.readTo === -Infinity &&
            !seasons.has(season) &&
            !isYearBasedSeason(season)
          );
        },
        holds: dates.keys(),
      };
    }
    case Provider.Letterboxd:
    case Provider.Hardcover:
      return null;
  }
}

const SERIALIZD_PAGE_CAP = 5;
/** Diary look-back margin. */
const SERIALIZD_MARGIN_MS = 7 * DAY_MS;

/** The show's diary entries, and how far back the read went (`-Infinity` for the whole diary). */
async function readSerializdDiary(params: {
  queryClient: QueryClient;
  username: string;
  tmdb: number;
  staleTime: number;
  since: number;
}) {
  const { queryClient, username, tmdb, staleTime, since } = params;
  const entries = [];
  let readTo = Infinity;
  for (let page = 1; page <= SERIALIZD_PAGE_CAP; page++) {
    const diary = await (page === 1
      ? readWithin(queryClient, serializdDiaryHeadRead(appDeps, username), staleTime)
      : queryClient.fetchQuery({ ...serializdDiaryPageQuery(username, page), staleTime }));
    const found = diary.entries.filter((entry) => entry.item.externalIds.tmdb === tmdb);
    entries.push(...found);
    if (serializdNextPage(diary, page) == null) return { entries, readTo: -Infinity };
    readTo = diary.readTo == null ? readTo : instantOf(diary.readTo);
    if (found.length === 0 && readTo < since - SERIALIZD_MARGIN_MS) break;
  }
  return { entries, readTo };
}

/** Whether the trackers' own season list has this episode. Specials never count. */
function inLayout(layout: SeasonLayout, key: string): boolean {
  const { season, number } = episodeOf(key);
  return layout.some(
    (slot) => season >= 1 && slot.season === season && number >= 1 && number <= slot.episodeCount,
  );
}

async function filmGaps(params: ReadParams, readers: readonly ProviderId[]): Promise<LogGap[]> {
  const logs = await Promise.all(
    readers.map((provider) => readFilm(params, provider).catch(() => null)),
  );
  return findLogGaps(
    logs.filter((log) => log != null),
    Date.now(),
  );
}

async function seriesGaps(params: ReadParams, readers: readonly ProviderId[]): Promise<LogGap[]> {
  const { queryClient, item } = params;
  const { tmdb, anilist } = item.externalIds;
  if (tmdb == null) return [];
  const [layout, alignment] = await Promise.all([
    runCore(cachedSeasonLayout(appEnv(queryClient), { tmdb })),
    anilist == null ? [] : runCore(cachedAlignment(appEnv(queryClient), { anilist })),
  ]);
  if (layout == null) return [];
  const entryNumbers = new Map<string, number>();
  for (const [entryNumber, episode] of canonicalEpisodes(alignment)) {
    const placed = placeInLayout(layout, episode);
    if (placed != null) entryNumbers.set(keyOf(placed), entryNumber);
  }
  const inScope = (key: string) =>
    inLayout(layout, key) && (item.type !== 'ANIME' || entryNumbers.has(key));

  const read = async (provider: ProviderId, since: number) => {
    const logs = await readSeries({ ...params, entryNumbers, since }, provider).catch(() => null);
    if (logs == null || [...logs.holds].some((key) => !isSpecial(key) && !inLayout(layout, key)))
      return [];
    return [{ ...logs, dates: new Map([...logs.dates].filter(([key]) => inScope(key))) }];
  };
  const others = (
    await Promise.all(
      readers.filter((id) => id !== Provider.Serializd).map((id) => read(id, Infinity)),
    )
  ).flat();
  const since = Math.min(
    ...others
      .flatMap(({ dates }) => [...dates.values()].map(instantOf))
      .filter((ms) => ms > DAY_MS),
  );
  const logs = readers.includes(Provider.Serializd)
    ? [...others, ...(await read(Provider.Serializd, since))]
    : others;

  let next = (logs.find(({ provider }) => provider === Provider.AniList)?.progress ?? 0) + 1;
  return findLogGaps(logs, Date.now()).flatMap(({ key, ...gap }) => {
    const entryEpisode = entryNumbers.get(key);
    const missing = gap.missing.filter((id) => id !== Provider.AniList || entryEpisode === next);
    if (missing.includes(Provider.AniList)) next += 1;
    return missing.length === 0 ? [] : [{ ...gap, missing, entryEpisode }];
  });
}

const isSpecial = (key: string) => episodeOf(key).season === 0;

/** The episodes one log call can take: a season, or everything on Trakt and Serializd. */
function batchesFor(
  item: NormalizedMediaItem,
  provider: ProviderId,
  gaps: readonly LogGap[],
): LogGap[][] {
  const mine = gaps.filter((gap) => gap.missing.includes(provider));
  if (mine.length === 0) return [];
  if (item.type !== 'TV' || provider === Provider.Trakt || provider === Provider.Serializd)
    return [mine];
  const seasons = new Set(mine.map((gap) => gap.episode?.season));
  return [...seasons].map((season) => mine.filter((gap) => gap.episode?.season === season));
}

function logVariables(
  item: NormalizedMediaItem,
  provider: ProviderId,
  batch: readonly LogGap[],
  preferred: ProviderId | undefined,
): LogMediaVariables {
  const now = new Date();
  const watchedAts = batch.map((gap) => sourceInstant(sourceFor(gap, preferred), now));
  const base: LogMediaVariables = {
    item,
    providers: [provider],
    retryOf: { rewatch: false, unsent: [provider] },
  };
  if (isFilm(item)) return { ...base, watchedAt: watchedAts[0] };
  if (item.type === 'ANIME') {
    return {
      ...base,
      entryEpisodes: batch.flatMap(({ entryEpisode }) => entryEpisode ?? []),
      entryEpisodeSource: Provider.AniList,
      watchedAts,
    };
  }
  return { ...base, episodes: batch.flatMap(({ episode }) => episode ?? []), watchedAts };
}

/** The planned logs that fill `gaps` on one provider. */
export function planGapWrites(
  queryClient: QueryClient,
  params: {
    item: NormalizedMediaItem;
    connected: readonly ProviderId[];
    provider: ProviderId;
    gaps: readonly LogGap[];
    preferred?: ProviderId;
  },
): Promise<LogWritePlan[]> {
  const { item, connected, provider, gaps, preferred } = params;
  return Promise.all(
    batchesFor(item, provider, gaps).map((batch) =>
      runCore(
        planLog(
          appEnv(queryClient),
          logVariables(item, provider, batch, preferred),
          connected,
          true,
        ),
      ),
    ),
  );
}

/** Whether the provider has a place for every gap. */
async function canWrite(
  queryClient: QueryClient,
  params: Parameters<typeof planGapWrites>[1],
): Promise<boolean> {
  const { item, provider, gaps } = params;
  const plans = await planGapWrites(queryClient, params);
  const planned = plans.every(
    (plan) =>
      plan.writeTargets.includes(provider) &&
      !plan.mappingSkips.has(provider) &&
      plan.unread.size === 0 &&
      plan.unconfirmed.length === 0 &&
      (provider !== Provider.Simkl ||
        simklEntryDropReason({
          ...plan.variables,
          ...(plan.simklEntryEpisodes != null ? { entryEpisodes: plan.simklEntryEpisodes } : {}),
        }) == null),
  );
  const { tmdb } = item.externalIds;
  if (!planned || provider !== Provider.Serializd || tmdb == null) return planned;
  const seasons = new Set(
    gaps.flatMap(({ missing, episode }) =>
      missing.includes(provider) && episode != null ? [episode.season] : [],
    ),
  );
  for (const season of seasons) {
    const { cache } = appEnv(queryClient);
    if ((await runCore(cache.getOrFetch(serializdSeasonIdRead(appDeps, tmdb, season)))) == null)
      return false;
  }
  return true;
}

export interface LogGaps {
  /** The item with the ids that the writes need. */
  item: NormalizedMediaItem;
  gaps: LogGap[];
}

const CACHED_MS = 5 * 60_000;
const RECENT_MS = 30_000;

/**
 * The proven gaps of a film or a series. A read that fails or cannot tell leaves its provider
 * out. A gap found in the cache is read again, then planned as a real log, before it counts.
 */
export async function loadLogGaps(
  queryClient: QueryClient,
  target: NormalizedMediaItem,
  connected: readonly ProviderId[],
  read: 'cached' | 'fresh' = 'cached',
): Promise<LogGaps> {
  const env = appEnv(queryClient);
  let item = await runCore(enrichExternalIds(env, target, connected));
  const none = { item, gaps: [] };
  const readers = providersForWrite(item, connected, 'log');
  if (item.tmdbTvVariant != null || readers.length < 2) return none;
  const { trakt, tmdb } = item.externalIds;
  if (!isFilm(item) && trakt == null && tmdb != null && readers.includes(Provider.Trakt)) {
    const found = await runCore(cachedTraktLookup(env, { source: 'tmdb', id: tmdb, kind: 'show' }));
    if (found?.externalIds.trakt != null)
      item = { ...item, externalIds: { ...item.externalIds, trakt: found.externalIds.trakt } };
  }

  const compare = (staleTime: number) =>
    (isFilm(item) ? filmGaps : seriesGaps)({ queryClient, item, staleTime }, readers);
  let gaps = await compare(read === 'fresh' ? 0 : CACHED_MS);
  if (gaps.length > 0 && read === 'cached') gaps = await compare(RECENT_MS);

  const waiting = pendingLogs()
    .filter(({ variables }) => sameProgressItem(variables.item, item))
    .flatMap(({ legs }) => Object.keys(legs));
  const writable = resolveWriteTargets(item, connected, {
    capability: 'log',
    platform: currentPlatform(),
    letterboxdUserscript: hasLetterboxdUserscript(),
  });
  const candidates = writable.filter(
    (provider) =>
      gaps.some((gap) => gap.missing.includes(provider)) &&
      !waiting.includes(provider) &&
      (read === 'fresh' || !wasJustLogged(provider, item)),
  );
  const proven = (
    await Promise.all(
      candidates.map((provider) =>
        canWrite(queryClient, { item, connected, provider, gaps }).then(
          (writes) => (writes ? [provider] : []),
          () => [],
        ),
      ),
    )
  ).flat();
  return {
    item,
    gaps: gaps.flatMap((gap) => {
      const missing = gap.missing.filter((provider) => proven.includes(provider));
      return missing.length === 0 ? [] : [{ ...gap, missing }];
    }),
  };
}
