import * as Effect from 'effect/Effect';

import { cachedAlignment } from '@/lib/core/alignment';
import { enrichExternalIds } from '@/lib/core/enrich';
import { ReadCancelled, type CachedRead, type ShinobuEnv } from '@/lib/core/env';
import {
  cachedAniListLaterCours,
  cachedAniZipIds,
  cachedSeasonLayout,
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
import {
  aniListEpisodesAt,
  aniListEpisodesOf,
  placeEntryEpisodes,
  reasonText,
  simklEpisodesOf,
  unfinishedText,
  type AlignmentRow,
} from '@/lib/providers/mapping/alignment';
import { logReadProvesAbsence, resolveWriteTargets } from '@/lib/providers/routing';
import { diaryHasEpisode, serializdLogLanded } from '@/lib/providers/serializd/diary';
import { parseSimklItemId } from '@/lib/providers/simkl/normalize';
import { Provider, type ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import {
  cachedSerializdSeasonIds,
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
  /** The release that Simkl has as one episode, when this log leaves its end out. */
  unfinished?: AlignmentRow;
}

const MAX_COUR_LOOKUPS = 8;

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((number, index) => number === b[index]);
}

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
    const alignment = yield* cachedAlignment(env, { anilist: id });
    const entry = aniListEpisodesAt(alignment, episodes);
    if (entry != null) {
      const simkl = simklEpisodesOf(alignment, entry);
      return {
        anilist: id,
        ...(ids.mal != null ? { mal: ids.mal } : {}),
        entry,
        ...('episodes' in simkl && !sameNumbers(simkl.episodes, entry)
          ? { simklEntry: simkl.episodes }
          : {}),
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

const withoutForeignShow = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  item: NormalizedMediaItem,
): Effect.fn.Return<NormalizedMediaItem, unknown> {
  const { anilist, tvdb, tmdb } = item.externalIds;
  if (
    item.type !== 'ANIME' ||
    item.isFilm === true ||
    anilist == null ||
    (tvdb == null && tmdb == null)
  ) {
    return item;
  }
  const own = yield* cachedAniZipIds(env, { anilistId: anilist });
  if (own?.tvdb == null) return item;
  const tvdbForeign = tvdb != null && own.tvdb !== tvdb;
  const resolvedTmdb =
    !tvdbForeign && tmdb != null ? yield* cachedTmdbTvIdByTvdb(env, own.tvdb) : null;
  const ownTmdb = resolvedTmdb ?? (tvdb == null ? own.tmdb : undefined);
  if (!tvdbForeign && (ownTmdb == null || ownTmdb === tmdb)) return item;
  const { trakt: _trakt, tmdb: _tmdb, tvdb: _tvdb, imdb: _imdb, ...externalIds } = item.externalIds;
  return { ...item, externalIds };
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
  const requested =
    variables.entryEpisodes != null && variables.entryEpisodes.length > 0
      ? yield* withoutForeignShow(env, variables.item)
      : variables.item;
  let item = yield* enrichExternalIds(env, requested, connected);

  const film = item.isFilm === true;
  const canonicalInput = film ? null : intendedEpisodes(variables);
  const entryInput =
    !film && variables.entryEpisodes != null && variables.entryEpisodes.length > 0
      ? variables.entryEpisodes
      : null;

  const laterSeason = canonicalInput?.some((episode) => episode.season !== 1) === true;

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
    (simklOrigin
      ? targets.includes(Provider.AniList) || canonicalTargets.length > 0
      : targets.includes(Provider.Simkl));
  const legacySimklReplay =
    anilistId != null &&
    variables.replay != null &&
    variables.entryEpisodeSource == null &&
    parseSimklItemId(variables.item.id) != null;
  if (canonicalTargets.length === 0 && !crossEntryDomains && !legacySimklReplay) {
    return { item, targets, domains: { canonical: null, entry: entryInput }, mappingSkips };
  }

  const { tvdb, tmdb, trakt } = item.externalIds;
  const [alignment, layout] = yield* Effect.all(
    [
      anilistId == null
        ? Effect.succeed([])
        : cachedAlignment(env, {
            anilist: anilistId,
            through: Math.max(...entryInput),
            total: item.totalEpisodes,
            simkl: crossEntryDomains && !legacySimklReplay,
            ...(canonicalTargets.length > 0 ? { show: { tvdb, tmdb } } : {}),
          }),
      canonicalTargets.length === 0
        ? Effect.succeed(null)
        : cachedSeasonLayout(env, {
            ...(tmdb != null ? { tmdb } : {}),
            ...(trakt != null ? { trakt } : {}),
          }),
    ],
    { concurrency: 'unbounded' },
  );
  const simkl = simklEpisodesOf(alignment, entryInput);
  if (legacySimklReplay && !('episodes' in simkl && sameNumbers(simkl.episodes, entryInput))) {
    for (const provider of targets) mappingSkips.set(provider, reasonText('unverified'));
    return { item, targets, domains: { canonical: null, entry: null }, mappingSkips };
  }
  const entry =
    simklOrigin && anilistId != null ? aniListEpisodesOf(alignment, entryInput) : entryInput;
  if (entry == null && targets.includes(Provider.AniList)) {
    mappingSkips.set(Provider.AniList, reasonText('no-simkl-match'));
  }
  const writesSimkl = crossEntryDomains && !simklOrigin;
  const unfinished = writesSimkl && 'unfinished' in simkl ? simkl.unfinished : undefined;
  if (unfinished != null) mappingSkips.set(Provider.Simkl, unfinishedText(unfinished));
  if (writesSimkl && 'unknown' in simkl)
    mappingSkips.set(Provider.Simkl, reasonText(simkl.unknown));
  const simklEntryEpisodes = simklOrigin
    ? entryInput
    : writesSimkl && 'episodes' in simkl && !sameNumbers(simkl.episodes, entryInput)
      ? simkl.episodes
      : undefined;

  const places =
    canonicalTargets.length === 0
      ? null
      : anilistId == null
        ? ({ ok: false, reason: reasonText('no-anilist-id') } as const)
        : entry == null
          ? ({ ok: false, reason: reasonText('no-simkl-match') } as const)
          : placeEntryEpisodes(alignment, entry, layout);
  if (places?.ok === false) {
    for (const provider of canonicalTargets) mappingSkips.set(provider, places.reason);
  }

  return {
    item,
    targets,
    domains: { canonical: places?.ok ? places.episodes : null, entry },
    mappingSkips,
    ...(simklEntryEpisodes != null ? { simklEntryEpisodes } : {}),
    ...(unfinished != null ? { unfinished } : {}),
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
      if (traktId == null) return fresh ? null : false;
      const progress = yield* recorded({ ...traktShowProgressRead(env, traktId), detached: true });
      return traktHasEpisodes(progress.watchedKeys, episodes);
    }

    case Provider.AniList: {
      const mediaId = item.externalIds.anilist;
      if (mediaId == null) return false;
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
      const page = yield* head.pipe(
        Effect.catch((error) => (error instanceof ReadCancelled ? head : Effect.fail(error))),
      );
      return diaryHasEpisode(page.entries, params);
    }

    case Provider.Letterboxd: {
      const { username } = env.letterboxd;
      if (username == null || episodes != null) return false;
      return (yield* recorded(letterboxdFilmWatchRead(env, username, item))) != null;
    }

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
  /** Includes mapping skips and their manual links. */
  writeTargets: ProviderId[];
  /** Targets reconcile found already in sync (skipped, no reason). */
  skipped: ProviderId[];
  mappingSkips: ReadonlyMap<ProviderId, string>;
  simklEntryEpisodes?: number[];
  /** The release that Simkl has as one episode, when this log leaves its end out. */
  unfinished?: AlignmentRow;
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
  const { item, targets, domains, mappingSkips, simklEntryEpisodes, unfinished } =
    yield* resolveLogPlan(env, variables, connected);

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
  const [readError] = unread.values();
  if (unread.size > 0) for (const provider of mappingSkips.keys()) unread.set(provider, readError);
  const records: ProviderWatchRecord[] = answers.flatMap(({ provider, hasIt }) =>
    hasIt == null ? [] : [{ provider, hasIt }],
  );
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
  const writeTargets = targets.filter((provider) => !skipped.includes(provider));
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
    ...(unfinished != null ? { unfinished } : {}),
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
  return plan.targets.map((provider): ProviderWriteOutcome => {
    if (plan.skipped.includes(provider)) return { provider, status: 'skipped' };
    const outcome = report.outcomes.find((candidate) => candidate.provider === provider);
    if (outcome == null) return { provider, status: 'error', message: 'missing outcome' };
    return provider === Provider.Simkl && outcome.status === 'skipped' && plan.unfinished != null
      ? { ...outcome, unfinished: plan.unfinished }
      : outcome;
  });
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
