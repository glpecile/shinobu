import {
  onlineManager,
  useMutation,
  useQueryClient,
  type InvalidateOptions,
  type InvalidateQueryFilters,
  type QueryClient,
} from '@tanstack/react-query';

import { simklPostCount } from '@/lib/core/log/adapters';
import {
  earliestSend,
  type LogMediaResult,
  type LogMediaVariables,
  type ProviderWriteOutcome,
  type ProviderWriteReport,
} from '@/lib/core/log/fan-out';
import {
  noLogTarget,
  planLog,
  planOutcomes,
  writeLog,
  type LogWritePlan,
} from '@/lib/core/log/plan';
import { sameProgressItem } from '@/lib/media-progress';
import { hasLetterboxdUserscript } from '@/lib/providers/letterboxd/userscript-bridge';
import { PROVIDERS } from '@/lib/providers/registry';
import {
  anilistMediaKind,
  canQueueLog,
  isManualWriteTarget,
  logReadProvesAbsence,
  resolveWriteTargets,
} from '@/lib/providers/routing';
import type { TraktShowProgressResult } from '@/lib/providers/trakt/normalize';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { appDeps, appEnv, runCore } from '@/state/env';
import { recordRecentTags } from '@/state/prefs/recent-tags';
import { anilistQueryKeys } from '@/state/queries/anilist';
import { DIARY_QUERY_ROOT } from '@/state/queries/diary-pages';
import { hardcoverQueryKeys } from '@/state/queries/hardcover';
import { letterboxdQueryKeys } from '@/state/queries/letterboxd';
import { serializdQueryKeys } from '@/state/queries/serializd';
import { simklQueryKeys } from '@/state/queries/simkl';
import { traktQueryKeys } from '@/state/queries/trakt';
import { upNextQueryKeys } from '@/state/queries/up-next';
import { watchlistQueryKeys } from '@/state/queries/watchlist';
import { currentUsableProviders, useConnectedProviders } from '@/state/session';
import { getSerializdUsername } from '@/state/session/serializd';
import type { NormalizedMediaItem } from '@/types/media';

import {
  MAX_PENDING_LOGS,
  beginReplay,
  sendablePendingLog,
  queuePendingLog,
  settleReplay,
  takePendingLegs,
} from './pending-logs';
import { removeWatchedFromWatchlist } from './remove-watched-from-watchlist';
import { currentPlatform } from './use-log-targets';

/** The Simkl posts that the last library refetch covers. */
let simklPostsSeen = 0;

export function invalidateAfterLog(
  queryClient: QueryClient,
  item: NormalizedMediaItem,
  succeeded: readonly ProviderId[],
  skipped: readonly ProviderId[] = [],
): Promise<void> {
  const refetches: Promise<void>[] = [];
  const invalidate = (filters: InvalidateQueryFilters, options?: InvalidateOptions) => {
    refetches.push(queryClient.invalidateQueries(filters, options));
  };
  // Invalidate with the enriched identity so provider reads can also match ids discovered
  // during the write.
  if (succeeded.includes(Provider.Trakt)) {
    const filmLike = item.type === 'MOVIE' || item.isFilm === true;
    invalidate({
      queryKey: filmLike ? traktQueryKeys.watchedMovies() : traktQueryKeys.watchedShows(),
    });
    // Trakt removes the watched show or season from the watchlist after an episode log.
    // Invalidate every watchlist sort.
    invalidate({ queryKey: traktQueryKeys.watchlistRoot() });
    const traktId = item.externalIds.trakt;
    if (!filmLike && traktId != null) {
      invalidate({
        queryKey: traktQueryKeys.showProgress(traktId),
      });
    }
  }
  if (succeeded.includes(Provider.AniList)) {
    if (item.externalIds.anilist != null)
      invalidate({ queryKey: anilistQueryKeys.relations(item.externalIds.anilist) });
    invalidate({ queryKey: anilistQueryKeys.library() });
    invalidate({
      queryKey:
        anilistMediaKind(item) === 'MANGA'
          ? anilistQueryKeys.currentMangaEntries()
          : anilistQueryKeys.currentAnimeEntries(),
    });
    const mediaId = item.externalIds.anilist;
    if (mediaId != null) {
      invalidate({
        queryKey: anilistQueryKeys.entryState(mediaId),
      });
    }
  }
  if (succeeded.includes(Provider.Simkl)) {
    // A history write can move an item between Simkl library buckets. Invalidate every filter
    // and the activities signal that gates refetch.
    const queryKey = simklQueryKeys.allItemsRoot();
    const posts = simklPostCount(appDeps);
    if (posts !== simklPostsSeen) void queryClient.cancelQueries({ queryKey }, { silent: true });
    simklPostsSeen = posts;
    invalidate({ queryKey }, { cancelRefetch: false });
    invalidate({ queryKey: simklQueryKeys.activities() });
  }
  if (succeeded.includes(Provider.Hardcover)) {
    invalidate({ queryKey: hardcoverQueryKeys.libraryRoot() });
    const bookId = item.externalIds.hardcover;
    invalidate({
      queryKey: hardcoverQueryKeys.listRoot(),
      predicate: ({ state }) => {
        if (bookId == null) return true;
        const data = state.data as
          { pages?: { entries?: { item?: NormalizedMediaItem }[] }[] } | undefined;
        return (
          !Array.isArray(data?.pages) ||
          data.pages.some(
            (page) =>
              !Array.isArray(page?.entries) ||
              page.entries.some(
                (entry) =>
                  typeof entry?.item?.externalIds?.hardcover !== 'number' ||
                  entry.item.externalIds.hardcover === bookId,
              ),
          )
        );
      },
    });
  }
  if (succeeded.includes(Provider.Serializd)) {
    const username = getSerializdUsername();
    if (username != null) {
      invalidate({ queryKey: serializdQueryKeys.watchedShows(username) });
      // Without revert: false, a read with old data resolves to that data instead of rejecting.
      void queryClient.cancelQueries(
        { queryKey: serializdQueryKeys.diaryHead(username) },
        { revert: false },
      );
      invalidate({ queryKey: serializdQueryKeys.diaryHead(username) });
      // A log resumes a paused or dropped show, which Coming Soon leaves out.
      invalidate({ queryKey: serializdQueryKeys.trackingLists(username) });
      invalidate({ queryKey: serializdQueryKeys.upcoming(username) });
    }
  }
  if (succeeded.includes(Provider.Letterboxd)) {
    // Only this film's watch reads changed; the root holds one HTML-scrape query per film.
    const tmdb = item.externalIds.tmdb ?? null;
    const slug =
      item.externalIds.letterboxd ??
      (tmdb != null
        ? (queryClient.getQueryData<string | null>(letterboxdQueryKeys.slug(tmdb)) ?? null)
        : null);
    invalidate({
      queryKey: letterboxdQueryKeys.filmWatchesRoot(),
      predicate: ({ queryKey }) =>
        (slug != null &&
          (queryKey[3] === slug ||
            (typeof queryKey[4] === 'number' &&
              queryClient.getQueryData(letterboxdQueryKeys.slug(queryKey[4])) === slug))) ||
        (tmdb != null && queryKey[4] === tmdb),
    });
    // A pre-write RSS response must not repopulate the shared input as fresh.
    void queryClient.cancelQueries({ queryKey: DIARY_QUERY_ROOT });
    void queryClient.cancelQueries({ queryKey: letterboxdQueryKeys.diaryRoot() });
    invalidate({ queryKey: letterboxdQueryKeys.diaryRoot(), refetchType: 'none' });
  }
  if (succeeded.length > 0) {
    invalidate({ queryKey: DIARY_QUERY_ROOT });
  }
  // Logs can change membership or status without a separate watchlist write.
  // Refresh the gather only after the provider entries it reads are stale.
  if (
    succeeded.includes(Provider.Trakt) ||
    succeeded.includes(Provider.AniList) ||
    succeeded.includes(Provider.Simkl) ||
    succeeded.includes(Provider.Hardcover)
  ) {
    invalidate({ queryKey: watchlistQueryKeys.inputs() });
  }
  // Invalidate Up Next after its sources. The active gather starts synchronously and would
  // otherwise reuse fresh pre-write data.
  // Skips also trigger it
  // because the provider can already be ahead of the cached cards.
  const touched = (provider: ProviderId) =>
    succeeded.includes(provider) || skipped.includes(provider);
  if (touched(Provider.Trakt) || touched(Provider.AniList) || touched(Provider.Simkl)) {
    invalidate({ queryKey: upNextQueryKeys.inputs() });
  }
  return Promise.all(refetches).then(() => undefined);
}

const JUST_LOGGED_MS = 10 * 60_000;
let justLogged: { provider: ProviderId; item: NormalizedMediaItem; at: number }[] = [];

/** Whether this session wrote a log of the title to `provider` minutes ago. */
export function wasJustLogged(provider: ProviderId, item: NormalizedMediaItem): boolean {
  const after = Date.now() - JUST_LOGGED_MS;
  return justLogged.some(
    (log) => log.provider === provider && log.at > after && sameProgressItem(item, log.item),
  );
}

/** Sends a planned log to its write targets. */
export async function writeLogPlan(
  queryClient: QueryClient,
  plan: LogWritePlan,
): Promise<ProviderWriteReport> {
  const report = await runCore(writeLog(appEnv(queryClient), plan));
  const at = Date.now();
  justLogged = [
    ...justLogged.filter((log) => log.at > at - JUST_LOGGED_MS),
    ...report.succeeded.map((provider) => ({ provider, item: plan.item, at })),
  ];
  return report;
}

/**
 * Queue eligible targets offline. Replays resolve routing and reconciliation after the
 * connection returns.
 */
function queueOffline(
  variables: LogMediaVariables,
  connected: readonly ProviderId[],
): LogMediaResult {
  const platform = currentPlatform();
  const userscript = hasLetterboxdUserscript();
  const targets = (
    variables.providers ??
    resolveWriteTargets(variables.item, connected, {
      capability: 'log',
      platform,
      letterboxdUserscript: userscript,
    })
  ).filter(
    (provider) =>
      connected.includes(provider) && !isManualWriteTarget(provider, platform, 'log', userscript),
  );
  if (targets.length === 0) {
    throw noLogTarget(variables.item);
  }
  const waiting = targets.filter((provider) => canQueueLog(provider, platform));
  const saved = waiting.length > 0 && queuePendingLog(variables, waiting, 'unsent');
  const queued = saved ? waiting : [];
  const outcomes = targets.map((provider): ProviderWriteOutcome =>
    queued.includes(provider)
      ? { provider, status: 'queued' }
      : {
          provider,
          status: 'error',
          message: waiting.includes(provider)
            ? `${MAX_PENDING_LOGS} logs already wait for a connection.`
            : `You are offline, and ${PROVIDERS[provider].label} logs are not saved for later.`,
        },
  );
  return {
    outcomes,
    succeeded: [],
    failed: targets.filter((provider) => !queued.includes(provider)),
    skipped: [],
    queued,
    unanswered: variables.retryOf?.unanswered,
    firstSend: variables.retryOf?.firstSend,
    rewatch: false,
  };
}

function withoutTargets(plan: LogWritePlan, dropped: readonly ProviderId[]): LogWritePlan {
  const keep = (provider: ProviderId) => !dropped.includes(provider);
  return {
    ...plan,
    targets: plan.targets.filter(keep),
    writeTargets: plan.writeTargets.filter(keep),
    skipped: plan.skipped.filter(keep),
  };
}

/** Settles with the last replay's write. Replays run one at a time. */
let replayWrite: Promise<unknown> = Promise.resolve();

/** Plan a log, write to every eligible provider in parallel, and report one outcome per target. */
export function useLogMedia() {
  const connected = useConnectedProviders();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (intent: LogMediaVariables): Promise<LogMediaResult> => {
      const replay = intent.replay;
      if (replay == null && !onlineManager.isOnline()) return queueOffline(intent, connected);

      // A log made by hand takes over the queued legs of the same watch. One
      // that may have landed makes this a retry, so it is never sent as a rewatch.
      let variables = intent;
      if (replay == null && intent.retryOf == null) {
        const asked = intent.providers ?? connected;
        const { maybeLanded, firstSend } = takePendingLegs(intent, asked);
        if (maybeLanded.length > 0) {
          await replayWrite;
          variables = {
            ...intent,
            retryOf: {
              rewatch: false,
              unsent: asked.filter((provider) => !maybeLanded.includes(provider)),
              unanswered: maybeLanded,
              firstSend,
            },
          };
        }
      }

      const planned = await runCore(planLog(appEnv(queryClient), variables, connected));
      const read = (variables.providers ?? []).filter((provider) => !planned.unread.has(provider));
      if (replay != null) sendablePendingLog(replay, currentUsableProviders());
      const replayed = replay == null ? null : beginReplay(replay, read);
      const plan =
        replayed == null
          ? planned
          : withoutTargets(
              planned,
              read.filter((provider) => replayed[provider] == null),
            );
      if (plan.targets.length === 0) {
        if (replay == null || replayed == null) {
          throw noLogTarget(plan.item);
        }
        // Thrown, the record would block every log queued behind it.
        settleReplay(replay, replayed, []);
        return { outcomes: [], succeeded: [], failed: [], skipped: [], queued: [], rewatch: false };
      }
      const { item, skipped } = plan;

      // A retry over a try sent at an unrecorded time keeps that time unknown.
      const retryOf = variables.retryOf;
      const now = Date.now();
      const watchedAt = plan.variables.watchedAt;
      const firstSend =
        retryOf?.unanswered?.length && retryOf.firstSend == null
          ? undefined
          : earliestSend(retryOf?.firstSend, {
              at: now,
              backdate: watchedAt == null ? now : Date.parse(watchedAt),
            });
      const write = writeLogPlan(queryClient, plan);
      if (replay != null) replayWrite = write.catch(() => {});
      const result = await write;

      const traktId = item.externalIds.trakt;
      const loggedEpisodes = plan.variables.episodes;
      if (result.succeeded.includes(Provider.Trakt) && traktId != null && loggedEpisodes != null) {
        queryClient.setQueryData<TraktShowProgressResult>(
          traktQueryKeys.showProgress(traktId),
          (progress) =>
            progress == null
              ? progress
              : {
                  ...progress,
                  watchedKeys: new Set([
                    ...progress.watchedKeys,
                    ...loggedEpisodes.map((episode) => `${episode.season}-${episode.number}`),
                  ]),
                },
        );
      }
      // A retry or replay checks fresh state. An in-sync skip there can be the first evidence
      // a write landed, so its other reads still need invalidation.
      const landed =
        variables.retryOf == null ? result.succeeded : [...result.succeeded, ...skipped];
      const settled = invalidateAfterLog(queryClient, item, landed, [
        ...skipped,
        ...result.skipped,
      ]);

      // The derived Letterboxd watchlist removal runs after the film log without holding the
      // sheet for another WebView round trip.
      if (result.succeeded.length > 0) {
        void removeWatchedFromWatchlist(queryClient, item, connected);
      }

      if (variables.tags != null && variables.tags.length > 0 && result.succeeded.length > 0) {
        recordRecentTags(variables.tags);
      }

      // Iterate the original targets so mapping skips still have an outcome even without a
      // reconcile decision.
      let outcomes = planOutcomes(plan, result);

      let queued: ProviderId[] = [];
      if (replay != null && replayed != null) {
        settleReplay(replay, replayed, outcomes);
      } else {
        // No answer came back, so the write may have landed. Keep it where a
        // fresh read can prove it did not, and send it again later. A rewatch
        // has no such proof: the provider records the watch either way.
        const unanswered = plan.rewatch
          ? []
          : outcomes
              .filter((outcome) => outcome.status === 'error' && outcome.transient === 'network')
              .map((outcome) => outcome.provider)
              .filter(
                (provider) =>
                  canQueueLog(provider, currentPlatform()) && logReadProvesAbsence(provider),
              );
        if (
          unanswered.length > 0 &&
          queuePendingLog(intent, unanswered, 'uncertain', Date.now(), firstSend)
        ) {
          queued = unanswered;
          outcomes = outcomes.map((outcome) =>
            queued.includes(outcome.provider)
              ? { provider: outcome.provider, status: 'queued' }
              : outcome,
          );
        }
      }

      return {
        ...result,
        outcomes,
        failed: result.failed.filter((provider) => !queued.includes(provider)),
        skipped,
        queued,
        unanswered: variables.retryOf?.unanswered,
        firstSend,
        rewatch: plan.rewatch,
        settled,
      };
    },
  });
}
