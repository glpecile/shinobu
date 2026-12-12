import {
  useMutation,
  useMutationState,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';

import { currentPlatform } from '@/features/log-media/use-log-targets';
import {
  createRefreshDeps,
  refreshNotifications,
  type RefreshOptions,
} from '@/features/notifications/refresh';
import type { ProviderFailure } from '@/lib/core/settle';
import type { UnwatchlistMediaVariables } from '@/lib/core/watchlist/remove-targets';
import type { WatchlistEntry } from '@/lib/core/watchlist/types';
import {
  unwatchlistMedia,
  type UnwatchlistMediaResult,
  type WatchlistRemovePayload,
} from '@/lib/core/watchlist/writes';
import type { ProviderId, WriteAdapter } from '@/lib/providers/types';
import { appEnv, runCore } from '@/state/env';
import { useConnectedProviders } from '@/state/session';

import { invalidateAfterWatchlist, shouldRefreshNotifications } from './invalidate';

export interface WatchlistRemoveDeps {
  /** Replaces the real writes. */
  adapters?: Partial<Record<ProviderId, WriteAdapter<WatchlistRemovePayload>>>;
  refresh: (queryClient: QueryClient, options: RefreshOptions) => Promise<void>;
}

export const watchlistRemoveDeps = (): WatchlistRemoveDeps => ({
  refresh: (queryClient, options) => refreshNotifications(createRefreshDeps(queryClient), options),
});

const WATCHLIST_REMOVE_MUTATION_ROOT = ['watchlist-media-remove'] as const;

function watchlistRemoveMutationKey(itemId: string) {
  return [...WATCHLIST_REMOVE_MUTATION_ROOT, itemId] as const;
}

function watchlistRemovePendingFilter(itemId: string) {
  return {
    mutationKey: watchlistRemoveMutationKey(itemId),
    status: 'pending',
  } as const;
}

export function useIsUnwatchlistPending(itemId: string): boolean {
  return useMutationState({ filters: watchlistRemovePendingFilter(itemId) }).length > 0;
}

export function useLatestUnwatchlistResult(itemId: string): UnwatchlistMediaResult | undefined {
  const results = useMutationState({
    filters: { mutationKey: watchlistRemoveMutationKey(itemId) },
    select: (mutation) => mutation.state.data as UnwatchlistMediaResult | undefined,
  });
  for (let index = results.length - 1; index >= 0; index -= 1) {
    const result = results[index];
    if (result != null) return result;
  }
  return undefined;
}

export async function runWatchlistRemove(
  queryClient: QueryClient,
  entry: WatchlistEntry,
  connected: readonly ProviderId[],
  errors: readonly ProviderFailure[] = [],
  variables: UnwatchlistMediaVariables = {},
  deps: WatchlistRemoveDeps = watchlistRemoveDeps(),
  incomplete: readonly ProviderId[] = [],
): Promise<UnwatchlistMediaResult> {
  const result = await runCore(
    unwatchlistMedia(
      appEnv(queryClient),
      entry,
      connected,
      { ...variables, errors, incomplete },
      deps.adapters,
    ),
  );

  invalidateAfterWatchlist(queryClient, result.item, result.succeeded);

  if (result.succeeded.length > 0 && shouldRefreshNotifications(result.item, currentPlatform())) {
    await deps.refresh(queryClient, { throttle: false });
  }

  return result;
}

export function useUnwatchlistMedia(
  entry: WatchlistEntry,
  errors: readonly ProviderFailure[] = [],
  incomplete: readonly ProviderId[] = [],
) {
  const connected = useConnectedProviders();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: watchlistRemoveMutationKey(entry.item.id),
    mutationFn: (variables: UnwatchlistMediaVariables): Promise<UnwatchlistMediaResult> =>
      runWatchlistRemove(
        queryClient,
        entry,
        connected,
        errors,
        variables,
        watchlistRemoveDeps(),
        incomplete,
      ),
  });
}
