import * as Effect from 'effect/Effect';

import { enrichExternalIds } from '@/lib/core/enrich';
import { ReadCancelled, type CachedRead, type ShinobuEnv } from '@/lib/core/env';
import {
  cachedAniListLaterCours,
  cachedAniListPrequel,
  cachedAniZipEpisodeMap,
  cachedAniZipIds,
  cachedSeasonLayout,
  cachedSimklNumbersMatchAniList,
  cachedTmdbTvIdByTvdb,
} from '@/lib/core/mapping';
import {
  anilistEntryStateRead,
  hardcoverBookEntryRead,
  letterboxdFilmWatchRead,
  serializdDiaryHeadRead,
  traktShowProgressRead,
  traktWatchedMoviesRead,
} from '@/lib/core/reads';
import { HardcoverStatus } from '@/lib/providers/hardcover/reads';
import type { AniZipEpisodeMap, AniZipEpisodeMapping } from '@/lib/providers/mapping/anizip';
import {
  continuePrequelTable,
  entryNumberFor,
  translateEntryEpisodes,
} from '@/lib/providers/mapping/episode-translation';
import { logReadProvesAbsence, resolveWriteTargets } from '@/lib/providers/routing';
import { diaryHasEpisode, serializdLogLanded } from '@/lib/providers/serializd/diary';
import { parseSimklItemId } from '@/lib/providers/simkl/normalize';
import { Provider, type ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import {
  cachedSerializdSeasonIds,
  isShiftedMap,
  logAdapters,
  withMappingSkips,
  withSimklEntryEpisodes,
  withUnconfirmed,
  withUnread,
} from './adapters';
import {
  fanOutLog,
  transientKind,
  type FirstSend,
  type LogMediaVariables,
  type ProviderWriteOutcome,
  type ProviderWriteReport,
} from './fan-out';
import {
  anilistHasEpisodes,
  anilistHasFilm,
  reconcileLogTargets,
  traktHasEpisodes,
  traktHasFilm,
  type LogDecision,
  type ProviderWatchRecord,
} from './reconcile';

function anidbEntryNumbers(
  map: AniZipEpisodeMap,
  entry: readonly number[],
): number[] | 'missing' | null {
  if (!isShiftedMap(map)) return null;
  const numbers = entry.map((n) => map.get(n)?.anidb);
  return numbers.every((n): n is number => n != null) ? numbers : 'missing';
}

function anilistEntryNumbers(
  map: AniZipEpisodeMap,
  anidbEntry: readonly number[],
): number[] | 'missing' | null {
  if (!isShiftedMap(map)) return null;
  const byAniDb = new Map([...map].map(([key, row]) => [row.anidb ?? key, key]));
  const numbers = anidbEntry.map((n) => byAniDb.get(n));
  return numbers.every((n): n is number => n != null) ? numbers : 'missing';
}

/** Simkl handles anime numbering in its adapter, so it stays out of the canonical tracker set. */
const CANONICAL_EPISODE_PROVIDERS: readonly ProviderId[] = [Provider.Trakt, Provider.Serializd];

function intendedEpisodes(
  variables: LogMediaVariables,
): Array<{ season: number; number: number }> | null {
  if (variables.episodes != null && variables.episodes.length > 0) {
    return variables.episodes;
  }
  if (variables.episode != null) return [variables.episode];
  return null;
}

/**
 * Films have neither episode domain. An unmappable anime batch keeps its entry numbers and has
 * no canonical numbers.
 */
interface LogDomains {
  canonical: Array<{ season: number; number: number }> | null;
  entry: number[] | null;
}

interface LogPlan {
  item: NormalizedMediaItem;
  targets: ProviderId[];
  domains: LogDomains;
  mappingSkips: Map<ProviderId, string>;
  simklEntryEpisodes?: number[];
}

/**
 * The entry's ani.zip table. When ani.zip hasn't mapped the entry yet, a first
 * series counts from S1E1, and a second cour continues its prequel's table
 * over `entryNumbers`.
 */
const entryEpisodeMap = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  item: NormalizedMediaItem,
  entryNumbers: readonly number[],
  own: AniZipEpisodeMapping,
): Effect.fn.Return<AniZipEpisodeMapping, unknown> {
  const anilistId = item.externalIds.anilist;
  if (anilistId == null) return null;
  if (own === 'unverified') return own;
  if (own != null && own.size > 0) return own;
  const [prequel, later] = yield* Effect.all(
    [cachedAniListPrequel(env, anilistId), cachedAniListLaterCours(env, anilistId)],
    { concurrency: 'unbounded' },
  );
  if (later?.length !== 0) return own;
  // A just-premiered show waits days for ani.zip, which lists it with an empty
  // table. With no prequel, entry episode n can only be the show's nth, and
  // `placeInLayout` still checks it. A failed ani.zip read (null) still skips.
  if (prequel === 'none' && own != null) {
    return new Map(entryNumbers.map((n) => [n, { season: 1, number: n, absolute: n }]));
  }
  if (prequel == null || prequel === 'none') return own;
  // AniList also links prequels that trackers keep as separate shows, such as
  // Naruto and Shippuden. A relation cannot vouch for shared numbering.
  const ids = yield* cachedAniZipIds(env, { anilistId: prequel.id });
  if (ids?.tvdb == null) return own;
  if (item.externalIds.tvdb != null) {
    if (ids.tvdb !== item.externalIds.tvdb) return own;
  } else if (
    item.externalIds.tmdb == null ||
    (yield* cachedTmdbTvIdByTvdb(env, ids.tvdb)) !== item.externalIds.tmdb
  ) {
    return own;
  }
  const prequelMap = yield* cachedAniZipEpisodeMap(env, prequel.id);
  if (prequelMap === 'unverified') return own;
  return continuePrequelTable(prequelMap, prequel.episodes, entryNumbers) ?? own;
});

// shortcut: search at most eight entries; widen this if a real franchise exceeds the limit.
const MAX_COUR_LOOKUPS = 8;

/**
 * Find the AniList cour that owns a canonical batch. Trackers may file several cours under one
 * show.
 */
const canonicalCourEntry = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  anilistId: number,
  episodes: ReadonlyArray<{ season: number; number: number }>,
): Effect.fn.Return<
  { anilist: number; mal?: number; entry: number[]; simklEntry?: number[] } | 'unmapped' | null,
  unknown
> {
  const queue = [anilistId];
  const seen = new Set(queue);
  let tvdb: number | undefined;
  for (let id = queue.shift(); id != null; id = queue.shift()) {
    const ids = yield* cachedAniZipIds(env, { anilistId: id });
    tvdb ??= ids?.tvdb;
    if (tvdb == null || ids?.tvdb !== tvdb) continue;
    const map = yield* cachedAniZipEpisodeMap(env, id);
    const entry =
      map == null || map === 'unverified'
        ? []
        : episodes.map((episode) => entryNumberFor(map, episode));
    if (entry.length > 0 && entry.every((number): number is number => number != null)) {
      const simklEntry = map != null && map !== 'unverified' ? anidbEntryNumbers(map, entry) : null;
      return {
        anilist: id,
        ...(ids.mal != null ? { mal: ids.mal } : {}),
        entry,
        ...(Array.isArray(simklEntry) ? { simklEntry } : {}),
      };
    }
    for (const next of (yield* cachedAniListLaterCours(env, id)) ?? []) {
      if (seen.has(next) || seen.size >= MAX_COUR_LOOKUPS) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return tvdb == null ? null : 'unmapped';
});

/**
 * Resolve identity, targets, and both episode numberings before reconciliation. The prefetch
 * follows the same path.
 */
const resolveLogPlan = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  variables: LogMediaVariables,
  connected: readonly ProviderId[],
): Effect.fn.Return<LogPlan, unknown> {
  let item = yield* enrichExternalIds(env, variables.item, connected);

  // A one-episode entry the enrichment filed as a film arrives as an episode
  // log; a film has no episodes.
  const film = item.isFilm === true;
  const canonicalInput = film ? null : intendedEpisodes(variables);
  const entryInput =
    !film && variables.entryEpisodes != null && variables.entryEpisodes.length > 0
      ? variables.entryEpisodes
      : null;

  const laterSeason = canonicalInput?.some((episode) => episode.season !== 1) === true;

  // A canonical batch logs to the AniList and Simkl entry of the cour that
  // owns it, as that cour's AniList page would.
  const anilistInput = item.externalIds.anilist;
  const found =
    entryInput == null &&
    anilistInput != null &&
    canonicalInput != null &&
    (laterSeason || connected.includes(Provider.AniList) || connected.includes(Provider.Simkl))
      ? yield* canonicalCourEntry(env, anilistInput, canonicalInput)
      : null;
  const cour =
    found != null &&
    found !== 'unmapped' &&
    (laterSeason ||
      found.anilist !== anilistInput ||
      found.simklEntry != null ||
      found.entry.some((number, index) => number !== canonicalInput?.[index].number))
      ? found
      : null;
  if (cour != null) {
    // The show's Simkl and MAL ids name its first cour.
    const { simkl: _simkl, ...withoutSimkl } = item.externalIds;
    const { mal: _mal, ...ids } = withoutSimkl;
    item = {
      ...item,
      type: 'ANIME',
      externalIds:
        cour.anilist === anilistInput
          ? {
              ...(item.type === 'TV' ? withoutSimkl : item.externalIds),
              ...(item.externalIds.mal == null && cour.mal != null ? { mal: cour.mal } : {}),
            }
          : { ...ids, anilist: cour.anilist, ...(cour.mal != null ? { mal: cour.mal } : {}) },
    };
  }

  const targets = resolveWriteTargets(item, connected, {
    capability: 'log',
    onlyProviders: variables.providers,
    platform: env.platform,
    letterboxdUserscript: env.letterboxdUserscript('log'),
  });

  const mappingSkips = new Map<ProviderId, string>();
  const unmapped = found === 'unmapped' || (cour == null && laterSeason);
  if (targets.includes(Provider.AniList) && entryInput == null && unmapped) {
    mappingSkips.set(Provider.AniList, 'Could not find the AniList entry for this season');
  }
  if (
    targets.includes(Provider.Simkl) &&
    entryInput == null &&
    item.externalIds.anilist != null &&
    (cour == null ? unmapped : item.externalIds.mal == null)
  ) {
    mappingSkips.set(
      Provider.Simkl,
      'Could not resolve a cour-specific Simkl identity for these episodes',
    );
  }
  if (entryInput == null) {
    const simklEntryEpisodes = found != null && found !== 'unmapped' ? found.simklEntry : undefined;
    return {
      item,
      targets,
      domains: {
        canonical: canonicalInput,
        entry:
          cour?.entry ??
          (!unmapped && canonicalInput != null
            ? canonicalInput.map((episode) => episode.number)
            : null),
      },
      mappingSkips,
      ...(simklEntryEpisodes != null ? { simklEntryEpisodes } : {}),
    };
  }

  const canonicalTargets = targets.filter((provider) =>
    CANONICAL_EPISODE_PROVIDERS.includes(provider),
  );
  const anilistId = item.externalIds.anilist;
  const simklOrigin = variables.entryEpisodeSource === Provider.Simkl;
  const crossEntryDomains =
    item.type === 'ANIME' &&
    anilistId != null &&
    targets.includes(simklOrigin ? Provider.AniList : Provider.Simkl);
  const legacySimklReplay =
    anilistId != null &&
    variables.replay != null &&
    variables.entryEpisodeSource == null &&
    parseSimklItemId(variables.item.id) != null;
  if (canonicalTargets.length === 0 && !crossEntryDomains && !legacySimklReplay) {
    return { item, targets, domains: { canonical: null, entry: entryInput }, mappingSkips };
  }

  const [own, layout] = yield* Effect.all(
    [
      anilistId == null ? Effect.succeed(null) : cachedAniZipEpisodeMap(env, anilistId),
      canonicalTargets.length === 0
        ? Effect.succeed(null)
        : cachedSeasonLayout(env, {
            ...(item.externalIds.tmdb != null ? { tmdb: item.externalIds.tmdb } : {}),
            ...(item.externalIds.trakt != null ? { trakt: item.externalIds.trakt } : {}),
          }),
    ],
    { concurrency: 'unbounded' },
  );
  const verifiedMap = own != null && own !== 'unverified' && own.size > 0 ? own : null;
  const simklAligned =
    verifiedMap == null &&
    own !== 'unverified' &&
    anilistId != null &&
    crossEntryDomains &&
    (yield* cachedSimklNumbersMatchAniList(env, anilistId));
  const knownMap = verifiedMap ?? (simklAligned ? new Map() : null);
  const entrySkip = 'ani.zip could not verify episode alignment for this entry';
  if (legacySimklReplay && (verifiedMap == null || isShiftedMap(verifiedMap))) {
    for (const provider of targets) mappingSkips.set(provider, entrySkip);
    return { item, targets, domains: { canonical: null, entry: null }, mappingSkips };
  }
  const remappedAniList =
    simklOrigin && anilistId != null
      ? knownMap == null
        ? 'missing'
        : anilistEntryNumbers(knownMap, entryInput)
      : null;
  const anilistEntry = remappedAniList === 'missing' ? null : (remappedAniList ?? entryInput);
  const simklEntry = simklOrigin
    ? entryInput
    : crossEntryDomains
      ? knownMap == null
        ? 'missing'
        : anidbEntryNumbers(knownMap, entryInput)
      : null;
  if (anilistEntry == null && targets.includes(Provider.AniList)) {
    mappingSkips.set(Provider.AniList, entrySkip);
  }
  if (simklEntry === 'missing') mappingSkips.set(Provider.Simkl, entrySkip);

  const episodeMapping =
    canonicalTargets.length > 0 && anilistEntry != null
      ? yield* entryEpisodeMap(env, item, anilistEntry, own)
      : null;
  const episodeMap = episodeMapping === 'unverified' ? null : episodeMapping;
  const needsExtrapolation =
    episodeMap != null &&
    episodeMap.size > 0 &&
    anilistEntry != null &&
    Math.max(...anilistEntry) > Math.max(...episodeMap.keys());
  const allowExtrapolation =
    needsExtrapolation && anilistId != null
      ? (yield* cachedAniListLaterCours(env, anilistId))?.length === 0
      : false;
  const translated =
    canonicalTargets.length === 0
      ? null
      : anilistId == null
        ? ({ ok: false, reason: 'no AniList id to resolve a canonical season from' } as const)
        : anilistEntry == null || episodeMapping === 'unverified'
          ? ({ ok: false, reason: entrySkip } as const)
          : translateEntryEpisodes(episodeMap, anilistEntry, {
              layout,
              allowExtrapolation,
              ...(item.totalEpisodes != null ? { declaredEpisodeCount: item.totalEpisodes } : {}),
            });

  if (translated?.ok === false) {
    for (const provider of canonicalTargets) mappingSkips.set(provider, translated.reason);
  }

  return {
    item,
    targets,
    domains: {
      canonical: translated?.ok ? translated.episodes : null,
      entry: anilistEntry,
    },
    mappingSkips,
    ...(Array.isArray(simklEntry) ? { simklEntryEpisodes: simklEntry } : {}),
  };
});

type WatchRead = 'cached' | 'fresh' | 'strict' | 'required';

/**
 * Check whether the provider records this watch. Replays require a fresh read and preserve
 * unknown results.
 */
function providerHasWatch(
  env: ShinobuEnv,
  provider: ProviderId,
  item: NormalizedMediaItem,
  domains: LogDomains,
  read: WatchRead = 'cached',
  sent?: FirstSend,
): Effect.Effect<boolean | null, unknown> {
  return recordedWatch(env, provider, item, domains, read !== 'cached', sent).pipe(
    Effect.catch((error) =>
      read === 'required' || (read === 'strict' && transientKind(error) != null)
        ? Effect.fail(error)
        : Effect.succeed(null),
    ),
  );
}

const recordedWatch = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  provider: ProviderId,
  item: NormalizedMediaItem,
  domains: LogDomains,
  fresh: boolean,
  sent: FirstSend | undefined,
): Effect.fn.Return<boolean | null, unknown> {
  const episodes = domains.canonical;
  const recorded = <A>(read: CachedRead<A>) =>
    env.cache.getOrFetch({ ...read, ...(fresh ? { staleMs: 0 } : {}) });
  switch (provider) {
    case Provider.Trakt: {
      if (episodes == null) {
        const watched = yield* recorded({ ...traktWatchedMoviesRead(env), detached: true });
        return traktHasFilm(watched, item);
      }
      const traktId = item.externalIds.trakt;
      // `logToTrakt` can still write by tmdb/tvdb id, so a retry can't rule it out.
      if (traktId == null) return fresh ? null : false;
      const progress = yield* recorded({ ...traktShowProgressRead(env, traktId), detached: true });
      return traktHasEpisodes(progress.watchedKeys, episodes);
    }

    case Provider.AniList: {
      const mediaId = item.externalIds.anilist;
      if (mediaId == null) return false;
      // A repeated volume log changes nothing on AniList: the write keeps
      // the higher volume count, and a reread starts only from a completed
      // entry. Hardcover alone decides a reread.
      if (item.type === 'BOOK') return null;
      const state = yield* recorded({ ...anilistEntryStateRead(env, mediaId), detached: true });
      const entryNumbers = domains.entry;
      return entryNumbers == null
        ? anilistHasFilm(state.entry)
        : anilistHasEpisodes(state.entry, entryNumbers);
    }

    case Provider.Serializd: {
      const tmdbId = item.externalIds.tmdb;
      const username = env.serializd.session?.username;
      if (tmdbId == null || username == null || episodes == null) return false;
      if (sent != null) {
        return yield* serializdLogLanded(env.serializd, { tmdbId, episodes, firstSend: sent });
      }
      if (episodes.length !== 1) return fresh ? null : false;
      const params = { tmdbId, episodeNumber: episodes[0].number, season: episodes[0].season };
      const loaded = env.loadedDiary().filter((entry) => entry.provider === Provider.Serializd);
      if (diaryHasEpisode(loaded, params)) return true;

      const head = recorded(serializdDiaryHeadRead(env, username));
      // Another log's success cancels a head read in flight. Read the page it invalidated.
      const page = yield* head.pipe(
        Effect.catch((error) => (error instanceof ReadCancelled ? head : Effect.fail(error))),
      );
      return diaryHasEpisode(page.entries, params);
    }

    case Provider.Letterboxd: {
      const { username } = env.letterboxd;
      if (username == null || episodes != null) return false;
      // The member film page proves a viewing; null only means "no evidence".
      return (yield* recorded(letterboxdFilmWatchRead(env, username, item))) != null;
    }

    // Simkl reconcile needs a fresh unfiltered library snapshot and AniDB numbering. Until
    // then, its watch state is unknown.
    case Provider.Simkl:
      return null;
    case Provider.Hardcover: {
      const bookId = item.externalIds.hardcover;
      if (bookId == null) return false;
      const entry = yield* recorded(hardcoverBookEntryRead(env, bookId));
      return entry?.statusId === HardcoverStatus.Read;
    }
  }
});

/** Warm the identity and reconciliation reads of a log before its confirmation. */
export const warmLogPlan = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  variables: LogMediaVariables,
  connected: readonly ProviderId[],
): Effect.fn.Return<void, unknown> {
  const plan = yield* resolveLogPlan(env, variables, connected);
  const live = plan.targets.filter((provider) => !plan.mappingSkips.has(provider));
  const tmdbId = plan.item.externalIds.tmdb;
  const episodes = plan.domains.canonical;
  yield* Effect.all(
    [
      ...live.map((provider) => providerHasWatch(env, provider, plan.item, plan.domains)),
      ...(live.includes(Provider.Serializd) && tmdbId != null && episodes != null
        ? [cachedSerializdSeasonIds(env, tmdbId, episodes)]
        : []),
    ],
    { concurrency: 'unbounded', discard: true },
  );
});

/** Resolved routing, numbering, and reconciliation for one log, before any write runs. */
export interface LogWritePlan {
  item: NormalizedMediaItem;
  targets: ProviderId[];
  /** Includes mapping skips so the normal outcome path supplies their manual links. */
  writeTargets: ProviderId[];
  /** Targets reconcile found already in sync (skipped, no reason). */
  skipped: ProviderId[];
  mappingSkips: ReadonlyMap<ProviderId, string>;
  simklEntryEpisodes?: number[];
  /** Retries with no proof an earlier write missed. */
  unconfirmed: ProviderId[];
  /** Replays waiting on an unanswered read. */
  unread: ReadonlyMap<ProviderId, unknown>;
  variables: LogMediaVariables;
  rewatch: boolean;
}

/**
 * Plans one log: the item with its ids, the targets, both episode numberings and
 * what each provider already records. Writes nothing.
 */
export const planLog = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  variables: LogMediaVariables,
  connected: readonly ProviderId[],
  requireFreshRead = false,
): Effect.fn.Return<LogWritePlan, unknown> {
  // Exclude manual-only targets here as well as in the sheet. Callers can pass their own
  // provider list.
  const { item, targets, domains, mappingSkips, simklEntryEpisodes } = yield* resolveLogPlan(
    env,
    variables,
    connected,
  );

  // An unmapped canonical season cannot participate in reconcile. Comparing first-season keys
  // can turn a rewatch into a catch-up.
  const reconcileTargets = targets.filter((provider) => !mappingSkips.has(provider));
  const retryOf = variables.retryOf;
  const unread = new Map<ProviderId, unknown>();
  const read = requireFreshRead
    ? 'required'
    : variables.replay != null
      ? 'strict'
      : retryOf != null
        ? 'fresh'
        : 'cached';
  const answers = yield* Effect.forEach(
    reconcileTargets,
    (provider) =>
      providerHasWatch(
        env,
        provider,
        item,
        domains,
        read,
        retryOf?.unanswered?.includes(provider) === true ? retryOf.firstSend : undefined,
      ).pipe(
        Effect.catch((error) => {
          unread.set(provider, error instanceof ReadCancelled ? error.cause : error);
          return Effect.succeed(null);
        }),
        Effect.map((hasIt) => ({ provider, hasIt })),
      ),
    { concurrency: 'unbounded' },
  );
  // A mapping skip is built from lookups that answer null when they fail.
  // While a read gets no answer they may have failed the same way, so the
  // skipped target waits too.
  const [readError] = unread.values();
  if (unread.size > 0) for (const provider of mappingSkips.keys()) unread.set(provider, readError);
  // A provider that can't report its state (null) is written but has no say
  // in catch-up vs. rewatch, like a mapping-skipped provider above.
  const records: ProviderWatchRecord[] = answers.flatMap(({ provider, hasIt }) =>
    hasIt == null ? [] : [{ provider, hasIt }],
  );
  // A retry keeps its round's rewatch decision, and a first-watch retry skips
  // a target whose failed write landed.
  const decisions: LogDecision[] =
    retryOf == null
      ? reconcileLogTargets(records)
      : records.map(({ provider, hasIt }) => ({
          provider,
          action: retryOf.rewatch ? 'rewatch' : hasIt ? 'skip' : 'log',
        }));
  const skipped = decisions
    .filter((decision) => decision.action === 'skip')
    .map((decision) => decision.provider);
  // Keep mapping-skipped targets in fan-out so the outcome includes the manual link.
  const writeTargets = targets.filter((provider) => !skipped.includes(provider));
  // An unanswered write may have landed. "No watch found" clears it only on a
  // provider whose read proves absence.
  const unconfirmed =
    retryOf?.rewatch === false
      ? answers
          .filter(
            ({ provider, hasIt }) =>
              !unread.has(provider) &&
              retryOf.unsent?.includes(provider) !== true &&
              (hasIt == null ||
                (!hasIt &&
                  retryOf.unanswered?.includes(provider) === true &&
                  !logReadProvesAbsence(provider))),
          )
          .map(({ provider }) => provider)
      : [];
  const rewatch =
    retryOf?.rewatch ??
    (decisions.length > 0 && decisions.every((decision) => decision.action === 'rewatch'));

  // Pass both resolved episode domains. Adapters accept a one-episode batch in place of a
  // separate episode field.
  const {
    episode: _episode,
    episodes: _episodes,
    entryEpisodes: _entryEpisodes,
    retryOf: _retryOf,
    replay: _replay,
    ...rest
  } = variables;

  return {
    item,
    targets,
    writeTargets,
    skipped,
    mappingSkips,
    ...(simklEntryEpisodes != null ? { simklEntryEpisodes } : {}),
    unconfirmed,
    unread,
    rewatch,
    variables: {
      ...rest,
      item,
      rewatch,
      ...(domains.canonical != null ? { episodes: domains.canonical } : {}),
      ...(domains.entry != null ? { entryEpisodes: domains.entry } : {}),
    },
  };
});

/** Sends a planned log to its write targets. The report leaves out the plan's own skips. */
export function writeLog(env: ShinobuEnv, plan: LogWritePlan): Effect.Effect<ProviderWriteReport> {
  const adapters = withUnread(
    withUnconfirmed(
      withMappingSkips(
        withSimklEntryEpisodes(logAdapters(env), plan.simklEntryEpisodes),
        plan.mappingSkips,
      ),
      plan.unconfirmed,
    ),
    plan.unread,
  );
  return Effect.promise(() => fanOutLog(adapters, plan.writeTargets, plan.variables));
}

/** One outcome per target of the plan, in routing order, with the targets already in sync. */
export function planOutcomes(
  plan: LogWritePlan,
  report: ProviderWriteReport,
): ProviderWriteOutcome[] {
  return plan.targets.map((provider) =>
    plan.skipped.includes(provider)
      ? { provider, status: 'skipped' }
      : (report.outcomes.find((outcome) => outcome.provider === provider) ?? {
          provider,
          status: 'error',
          message: 'missing outcome',
        }),
  );
}

export function noLogTarget(item: Pick<NormalizedMediaItem, 'title'>): Error {
  return new Error(`No connected provider can log “${item.title}”`);
}

/** Plans one log and writes it to every target. Fails when no connected provider can take it. */
export const logMedia = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  variables: LogMediaVariables,
  connected: readonly ProviderId[],
): Effect.fn.Return<ProviderWriteReport, unknown> {
  const plan = yield* planLog(env, variables, connected);
  if (plan.targets.length === 0) return yield* Effect.fail(noLogTarget(plan.item));
  const report = yield* writeLog(env, plan);
  return {
    ...report,
    outcomes: planOutcomes(plan, report),
    skipped: [...plan.skipped, ...report.skipped],
  };
});
