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
import {
  watchlistMedia,
  type WatchlistMediaResult,
  type WatchlistMediaVariables,
  type WatchlistWritePayload,
} from '@/lib/core/watchlist/writes';
import type { ProviderId, WriteAdapter } from '@/lib/providers/types';
import { appEnv, runCore } from '@/state/env';
import { useConnectedProviders } from '@/state/session';
import type { NormalizedMediaItem } from '@/types/media';

import { invalidateAfterWatchlist, shouldRefreshNotifications } from './invalidate';

export interface WatchlistWriteDeps {
  /** Replaces the real writes. */
  adapters?: Partial<Record<ProviderId, WriteAdapter<WatchlistWritePayload>>>;
  refresh: (queryClient: QueryClient, options: RefreshOptions) => Promise<void>;
}

const watchlistWriteDeps = (): WatchlistWriteDeps => ({
  refresh: (queryClient, options) => refreshNotifications(createRefreshDeps(queryClient), options),
});

const WATCHLIST_MUTATION_ROOT = ['watchlist-media'] as const;

function watchlistMutationKey(itemId: string) {
  return [...WATCHLIST_MUTATION_ROOT, itemId] as const;
}

function watchlistPendingFilter(itemId: string) {
  return { mutationKey: watchlistMutationKey(itemId), status: 'pending' } as const;
}

export function useIsWatchlistWritePending(itemId: string): boolean {
  return useMutationState({ filters: watchlistPendingFilter(itemId) }).length > 0;
}

export function useLatestWatchlistResult(itemId: string): WatchlistMediaResult | undefined {
  const results = useMutationState({
    filters: { mutationKey: watchlistMutationKey(itemId) },
    select: (mutation) => mutation.state.data as WatchlistMediaResult | undefined,
  });
  for (let index = results.length - 1; index >= 0; index -= 1) {
    const result = results[index];
    if (result != null) return result;
  }
  return undefined;
}

export async function runWatchlistWrite(
  queryClient: QueryClient,
  item: NormalizedMediaItem,
  connected: readonly ProviderId[],
  variables: WatchlistMediaVariables = {},
  deps: WatchlistWriteDeps = watchlistWriteDeps(),
): Promise<WatchlistMediaResult> {
  const result = await runCore(
    watchlistMedia(appEnv(queryClient), item, connected, variables, deps.adapters),
  );

  invalidateAfterWatchlist(queryClient, result.item, result.succeeded);

  if (result.succeeded.length > 0 && shouldRefreshNotifications(result.item, currentPlatform())) {
    await deps.refresh(queryClient, { throttle: false });
  }

  return result;
}

export function useWatchlistMedia(item: NormalizedMediaItem) {
  const connected = useConnectedProviders();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: watchlistMutationKey(item.id),
    mutationFn: (variables: WatchlistMediaVariables): Promise<WatchlistMediaResult> =>
      runWatchlistWrite(queryClient, item, connected, variables),
  });
}
