import * as Effect from 'effect/Effect';

import { dayKeyForInstant } from '@/lib/core/diary/merge';
import type { ProviderDeps, ShinobuEnv } from '@/lib/core/env';
import { cachedAniZipEpisodeMap } from '@/lib/core/mapping';
import { serializdSeasonIdRead } from '@/lib/core/reads';
import { logToAniList } from '@/lib/providers/anilist/writes';
import { logToHardcover } from '@/lib/providers/hardcover/writes';
import { logToLetterboxd } from '@/lib/providers/letterboxd/writes';
import type { AniZipEpisodeMap } from '@/lib/providers/mapping/anizip';
import { PROVIDERS } from '@/lib/providers/registry';
import { isYearBasedSeason } from '@/lib/providers/serializd/season-id';
import { logToSerializd } from '@/lib/providers/serializd/writes';
import {
  editSimklDate,
  logToSimkl,
  simklEntryDropReason,
  type SimklDateEdit,
  type SimklLogEntry,
} from '@/lib/providers/simkl/writes';
import type { TokenStore } from '@/lib/providers/token-store';
import { logToTrakt } from '@/lib/providers/trakt/writes';
import type { ProviderId, ProviderWriteResult, WriteAdapter } from '@/lib/providers/types';
import { localDay } from '@/lib/time/relative-day';

import { createAniListWriteQueue, type AniListWriteQueue } from './anilist-write-queue';
import { worstWriteOutcome, type LogMediaVariables } from './fan-out';
import { createSimklLogQueue, type SimklLogQueue } from './simkl-write-lock';

export type LogAdapters = Partial<Record<ProviderId, WriteAdapter<LogMediaVariables>>>;

const anilistQueues = new WeakMap<TokenStore, AniListWriteQueue>();

/** Serialize AniList writes to keep two logs from regressing the same progress counter. One queue per account. */
function anilistQueue({ anilist }: ProviderDeps): AniListWriteQueue {
  let queue = anilistQueues.get(anilist.tokens);
  if (queue == null) {
    queue = createAniListWriteQueue();
    anilistQueues.set(anilist.tokens, queue);
  }
  return queue;
}

type SimklJob = SimklLogEntry | { edit: SimklDateEdit };

const simklQueues = new WeakMap<TokenStore, SimklLogQueue<SimklJob>>();
const simklPosts = new WeakMap<TokenStore, number>();

/** How many logs this account's queue has posted. Date edits do not count. */
export function simklPostCount({ simkl }: ProviderDeps): number {
  return simklPosts.get(simkl.tokens) ?? 0;
}

/**
 * The one gate every Simkl history write passes through (see
 * `simkl-write-lock.ts`). One queue per account: the lock is per user, not per
 * sheet or per mutation.
 */
function simklQueue(env: ProviderDeps): SimklLogQueue<SimklJob> {
  const { tokens } = env.simkl;
  let queue = simklQueues.get(tokens);
  if (queue == null) {
    queue = createSimklLogQueue<SimklJob>(
      async (jobs) => {
        const [first] = jobs;
        if (first != null && 'edit' in first) {
          return [await Effect.runPromise(editSimklDate(env.simkl, first.edit))];
        }
        const results = await Effect.runPromise(
          logToSimkl(
            env.simkl,
            jobs.filter((job): job is SimklLogEntry => !('edit' in job)),
          ),
        );
        simklPosts.set(tokens, simklPostCount(env) + 1);
        return results;
      },
      undefined,
      (job) => !('edit' in job),
    );
    simklQueues.set(tokens, queue);
  }
  return queue;
}

/** A date edit waits its turn behind every other Simkl write. */
export function queueSimklDateEdit(
  env: ProviderDeps,
  edit: SimklDateEdit,
): Promise<ProviderWriteResult> {
  return simklQueue(env).log({ edit });
}

function anilistProgress({
  episode,
  episodes,
  entryEpisodes,
}: Pick<LogMediaVariables, 'episode' | 'episodes' | 'entryEpisodes'>): number | null {
  if (entryEpisodes != null && entryEpisodes.length > 0) {
    return Math.max(...entryEpisodes);
  }
  if (episode != null) return episode.number;
  if (episodes != null && episodes.length > 0) {
    return Math.max(...episodes.map((e) => e.number));
  }
  return null;
}

/** Reads Serializd's season ids, by season number, through their cached read. */
export const cachedSerializdSeasonIds = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  tmdbId: number,
  episodes: ReadonlyArray<{ season: number }>,
): Effect.fn.Return<Map<number, number | null>, unknown> {
  const ids = new Map<number, number | null>();
  for (const season of new Set(episodes.map((episode) => episode.season))) {
    if (isYearBasedSeason(season)) continue;
    // One at a time, so a log over many seasons does not send a burst of reads.
    ids.set(season, yield* env.cache.getOrFetch(serializdSeasonIdRead(env, tmdbId, season)));
  }
  return ids;
});

function serializdLogAdapter(env: ShinobuEnv): WriteAdapter<LogMediaVariables> {
  return async ({ item, episode, episodes, watchedAt, tags, rewatch, liked }) => {
    const tmdbId = item.externalIds.tmdb;
    const logged = episodes ?? (episode != null ? [episode] : []);
    const seasonIds =
      tmdbId == null
        ? new Map()
        : await Effect.runPromise(cachedSerializdSeasonIds(env, tmdbId, logged));
    return Effect.runPromise(
      logToSerializd(env.serializd, item, {
        liked,
        ...(episode != null ? { episode } : {}),
        ...(episodes != null ? { episodes } : {}),
        ...(watchedAt != null ? { watchedAt } : {}),
        ...(tags != null && tags.length > 0 ? { tags } : {}),
        ...(rewatch === true ? { rewatch: true } : {}),
        seasonIds,
      }),
    );
  };
}

function okResult(): ProviderWriteResult {
  return { status: 'ok' };
}

export function isShiftedMap(map: AniZipEpisodeMap): boolean {
  for (const row of map.values()) {
    if (row.anidb != null) return true;
  }
  return false;
}

function anidbEpisodeMap(map: AniZipEpisodeMap | null): AniZipEpisodeMap | null {
  if (map == null || !isShiftedMap(map)) return map;
  return new Map([...map].map(([key, row]) => [row.anidb ?? key, row]));
}

/**
 * A canonical batch needs the cached reverse mapping before Simkl can write AniDB episode
 * numbers.
 */
export function simklLogAdapter(
  env: ShinobuEnv,
  log: (entry: SimklLogEntry) => Promise<ProviderWriteResult> = simklQueue(env).log,
): WriteAdapter<LogMediaVariables> {
  return async ({ item, episode, episodes, entryEpisodes, watchedAt }) => {
    const needsMap =
      item.type === 'ANIME' &&
      item.isFilm !== true &&
      (entryEpisodes == null || entryEpisodes.length === 0) &&
      (episodes != null || episode != null);
    const anilistId = item.externalIds.anilist;
    const episodeMap =
      needsMap && anilistId != null
        ? await Effect.runPromise(cachedAniZipEpisodeMap(env, anilistId)).catch(() => null)
        : null;
    const entry: SimklLogEntry = {
      item,
      ...(episode != null ? { episode } : {}),
      ...(episodes != null ? { episodes } : {}),
      ...(entryEpisodes != null ? { entryEpisodes } : {}),
      ...(watchedAt != null ? { watchedAt } : {}),
      episodeMap: episodeMap === 'unverified' ? null : anidbEpisodeMap(episodeMap),
    };
    const dropReason = simklEntryDropReason(entry);
    if (dropReason != null) return { status: 'skipped', reason: dropReason };
    return log(entry);
  };
}

/** One log per watch date of a batch with `watchedAts`, oldest first. */
function logsByDate({ watchedAts, ...log }: LogMediaVariables): LogMediaVariables[] {
  if (watchedAts == null) return [log];
  return [...new Set(watchedAts)].sort().map((watchedAt) => {
    const onDate = <T>(batch: T[] | undefined) =>
      batch?.filter((_, index) => watchedAts[index] === watchedAt);
    return {
      ...log,
      watchedAt,
      episodes: onDate(log.episodes),
      entryEpisodes: onDate(log.entryEpisodes),
    };
  });
}

/** One write adapter per provider. Each runs its Effect to the end, whatever happens to its caller. */
export function logAdapters(env: ShinobuEnv): LogAdapters {
  const simkl = simklLogAdapter(env);
  const serializd = serializdLogAdapter(env);
  return {
    // Resolves a ProviderWriteResult itself: a rewatch play Trakt's own
    // "Disable Multiple Plays" setting declines comes back as a reasoned skip.
    trakt: ({ item, episode, episodes, watchedAt, watchedAts }) =>
      Effect.runPromise(
        logToTrakt(env.trakt, item, {
          ...(episode != null ? { episode } : {}),
          ...(episodes != null
            ? {
                episodes: episodes.map((logged, index) =>
                  watchedAts == null ? logged : { ...logged, watchedAt: watchedAts[index] },
                ),
              }
            : {}),
          ...(watchedAt != null ? { watchedAt } : {}),
        }),
      ),
    // AniList writes entry-relative episodes. Canonical tracker seasons can put a cour's episode
    // on the wrong entry.
    anilist: ({ item, episode, episodes, entryEpisodes, rewatch, reading, watchedAt }) => {
      // A bridged Hardcover book writes its volume, never its page (plan 0117 B5).
      if (item.type === 'BOOK') {
        const volume = item.anilistVolume;
        return volume == null || reading == null
          ? Promise.resolve({ status: 'skipped', reason: 'needs the book’s AniList volume' })
          : anilistQueue(env).submit(null, 0, () =>
              Effect.runPromise(
                logToAniList(env.anilist, item, {
                  volume: { number: volume, finished: reading.finished },
                  ...(rewatch === true ? { rewatch: true } : {}),
                }),
              ).then(okResult),
            );
      }
      const progress = anilistProgress({ episode, episodes, entryEpisodes });
      const mediaId = item.externalIds.anilist;
      return anilistQueue(env).submit(
        // Foldable only where the write is a progress counter: a film's rewatch
        // *increments* `repeat`, so two of those are two facts.
        progress != null && mediaId != null ? `${mediaId}:${rewatch === true}` : null,
        progress ?? 0,
        () =>
          Effect.runPromise(
            logToAniList(env.anilist, item, {
              ...(progress != null ? { progress } : {}),
              ...(rewatch === true ? { rewatch: true } : {}),
              ...(watchedAt != null ? { completedOn: localDay(new Date(watchedAt)) } : {}),
            }),
          ).then(okResult),
        rewatch === true && progress != null && mediaId != null ? `${mediaId}:false` : undefined,
      );
    },
    // Use the signed-in WebView or userscript for Letterboxd diary writes. The public relay only
    // permits GET.
    letterboxd: ({ item, watchedAt, tags, rewatch, liked }) =>
      Effect.runPromise(
        logToLetterboxd(env.letterboxd, item, {
          liked,
          ...(watchedAt != null ? { watchedAt } : {}),
          ...(tags != null && tags.length > 0 ? { tags } : {}),
          ...(rewatch === true ? { rewatch: true } : {}),
        }),
      ).then(okResult),
    // A book's day is the reader's calendar day, so it is taken in the device
    // time zone. `watchedAt` is present only on a backdated log.
    hardcover: ({ item, reading, watchedAt, rewatch }) =>
      reading == null
        ? Promise.resolve({ status: 'skipped', reason: 'needs a page or a finished book to log' })
        : Effect.runPromise(
            logToHardcover(env.hardcover, item, {
              reading,
              date: dayKeyForInstant(
                watchedAt != null ? new Date(watchedAt) : new Date(),
                Intl.DateTimeFormat().resolvedOptions().timeZone,
              ),
              ...(watchedAt != null ? { at: watchedAt } : {}),
              ...(rewatch === true ? { reread: true } : {}),
            }),
          ),
    simkl: async (variables) => {
      const settled = await Promise.allSettled(logsByDate(variables).map(simkl));
      const failed = settled.find((result) => result.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;
      return worstWriteOutcome(
        settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : [])),
      );
    },
    serializd: async (variables) => {
      const results: Awaited<ReturnType<typeof serializd>>[] = [];
      const logs = variables.watchedAts?.map((watchedAt, index) => ({
        ...variables,
        watchedAt,
        episodes: variables.episodes?.slice(index, index + 1),
        entryEpisodes: variables.entryEpisodes?.slice(index, index + 1),
      })) ?? [variables];
      for (const log of logs) results.push(await serializd(log));
      return worstWriteOutcome(results);
    },
  };
}

function replaceAdapters<T>(
  adapters: LogAdapters,
  entries: Iterable<readonly [ProviderId, T]>,
  adapterFor: (value: T) => WriteAdapter<LogMediaVariables>,
): LogAdapters {
  return {
    ...adapters,
    ...Object.fromEntries(
      Array.from(entries, ([provider, value]) => [provider, adapterFor(value)]),
    ),
  };
}

export function withSimklEntryEpisodes(
  adapters: LogAdapters,
  simklEntryEpisodes: readonly number[] | undefined,
): LogAdapters {
  if (simklEntryEpisodes == null || adapters.simkl == null) return adapters;
  const simkl = adapters.simkl;
  return {
    ...adapters,
    simkl: (variables) => simkl({ ...variables, entryEpisodes: [...simklEntryEpisodes] }),
  };
}

/** Keep mapping skips in fan-out so each outcome carries its manual link. */
export function withMappingSkips(
  adapters: LogAdapters,
  mappingSkips: ReadonlyMap<ProviderId, string>,
): LogAdapters {
  return replaceAdapters(
    adapters,
    mappingSkips,
    (reason) => () => Promise.resolve({ status: 'skipped', reason }),
  );
}

/**
 * Fails, without writing, each retried target that couldn't say whether its
 * failed write landed: resending could log the watch twice. The error keeps
 * it in `failed`, so the report links to the provider and Try again re-reads.
 */
export function withUnconfirmed(
  adapters: LogAdapters,
  unconfirmed: readonly ProviderId[],
): LogAdapters {
  return replaceAdapters(
    adapters,
    unconfirmed.map((provider) => [provider, PROVIDERS[provider].label] as const),
    (label) => () =>
      Promise.reject(
        new Error(`Couldn’t check whether the last try reached ${label}, so it wasn’t sent again.`),
      ),
  );
}

/**
 * Fails, without writing, each replayed target whose watch-state read got no
 * answer. The read's own error is the outcome, so the report says the target
 * could succeed later.
 */
export function withUnread(
  adapters: LogAdapters,
  unread: ReadonlyMap<ProviderId, unknown>,
): LogAdapters {
  return replaceAdapters(adapters, unread, (error) => () => Promise.reject(error));
}
