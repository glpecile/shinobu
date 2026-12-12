import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { providersForWrite } from '@/lib/providers/routing';
import type { ProviderId } from '@/lib/providers/types';
import { DIARY_QUERY_ROOT } from '@/state/queries/diary-pages';
import { useConnectedProviders } from '@/state/session';
import type { NormalizedMediaItem } from '@/types/media';
import {
  worstWriteOutcome,
  type ProviderWriteOutcome,
  type ProviderWriteReport,
} from '@/lib/core/log/fan-out';
import { loadLogGaps, planGapWrites } from '@/state/queries/log-gaps';
import { removeWatchedFromWatchlist } from './remove-watched-from-watchlist';
import { invalidateAfterLog, writeLogPlan } from './use-log-media';

export const LOG_GAPS_QUERY_ROOT = [...DIARY_QUERY_ROOT, 'log-gaps'] as const;

export const logGapsItemKey = (item: NormalizedMediaItem) =>
  [...LOG_GAPS_QUERY_ROOT, item.id] as const;

export function useLogGapsQuery(item: NormalizedMediaItem) {
  const queryClient = useQueryClient();
  const connected = useConnectedProviders();
  return useQuery({
    queryKey: [...logGapsItemKey(item), connected.join(','), item.externalIds],
    queryFn: () => loadLogGaps(queryClient, item, connected),
    enabled:
      item.type !== 'MANGA' &&
      item.type !== 'BOOK' &&
      item.tmdbTvVariant == null &&
      providersForWrite(item, connected, 'log').length > 1,
    staleTime: 5 * 60_000,
  });
}

/** Reads every provider again, then copies the missing logs to `providers`. */
export function useSyncLogs(item: NormalizedMediaItem) {
  const queryClient = useQueryClient();
  const connected = useConnectedProviders();
  return useMutation({
    mutationFn: async (variables: {
      providers: readonly ProviderId[];
      /** The provider whose date wins where dates differ. */
      source?: ProviderId;
    }): Promise<ProviderWriteReport> => {
      const { item: target, gaps } = await loadLogGaps(queryClient, item, connected, 'fresh');
      const synced = await Promise.all(
        variables.providers.map(async (provider) => {
          try {
            const plans = await planGapWrites(queryClient, {
              item: target,
              connected,
              provider,
              gaps,
              preferred: variables.source,
            });
            const reports = await Promise.all(plans.map((plan) => writeLogPlan(queryClient, plan)));
            return { provider, plans, outcomes: reports.flatMap((report) => report.outcomes) };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              provider,
              plans: [],
              outcomes: [{ provider, status: 'error', message } satisfies ProviderWriteOutcome],
            };
          }
        }),
      );
      for (const { provider, plans } of synced)
        for (const plan of plans) void invalidateAfterLog(queryClient, plan.item, [provider]);

      const outcomes = synced.map(({ provider, outcomes: written }) => worstOf(provider, written));
      const withStatus = (status: ProviderWriteOutcome['status']) =>
        outcomes.filter((outcome) => outcome.status === status).map(({ provider }) => provider);
      const succeeded = withStatus('ok');
      if (succeeded.length > 0) void removeWatchedFromWatchlist(queryClient, target, connected);
      return { outcomes, succeeded, failed: withStatus('error'), skipped: withStatus('skipped') };
    },
  });
}

/** One outcome for a provider that took several logs. */
function worstOf(
  provider: ProviderId,
  outcomes: readonly ProviderWriteOutcome[],
): ProviderWriteOutcome {
  return (
    worstWriteOutcome(outcomes) ?? {
      provider,
      status: 'skipped',
      reason: 'the last check found no missing log, so nothing was sent',
    }
  );
}
