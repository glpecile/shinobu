import {
  useMutation,
  useMutationState,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';

import { currentPlatform } from '@/features/log-media/use-log-targets';
import { createRefreshDeps, refreshNotifications } from '@/features/notifications/refresh';
import { invalidateAfterWatchlist } from '@/features/watchlist-media/invalidate';
import { setTrackingStatus, type TrackingStatusVariables } from '@/lib/core/tracking-status';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { appEnv, runCore } from '@/state/env';
import { serializdQueryKeys } from '@/state/queries/serializd';
import { useConnectedProviders } from '@/state/session';
import { getSerializdUsername } from '@/state/session/serializd';
import type { NormalizedMediaItem } from '@/types/media';

function trackingMutationKey(itemId: string) {
  return ['tracking-status', itemId] as const;
}

export function useIsTrackingStatusPending(itemId: string): boolean {
  return (
    useMutationState({
      filters: { mutationKey: trackingMutationKey(itemId), status: 'pending' },
    }).length > 0
  );
}

async function runTrackingStatusWrite(
  queryClient: QueryClient,
  item: NormalizedMediaItem,
  connected: readonly ProviderId[],
  variables: TrackingStatusVariables,
) {
  const result = await runCore(setTrackingStatus(appEnv(queryClient), item, connected, variables));
  invalidateAfterWatchlist(queryClient, result.item, result.succeeded);
  const serializdUser = getSerializdUsername();
  if (serializdUser != null && result.succeeded.includes(Provider.Serializd)) {
    // Serializd leaves paused and dropped shows out of Coming Soon.
    queryClient.invalidateQueries({ queryKey: serializdQueryKeys.trackingLists(serializdUser) });
    queryClient.invalidateQueries({ queryKey: serializdQueryKeys.upcoming(serializdUser) });
  }
  if (result.succeeded.length > 0 && currentPlatform() !== 'web') {
    await refreshNotifications(createRefreshDeps(queryClient), { throttle: false });
  }
  return result;
}

export function useTrackingStatus(item: NormalizedMediaItem) {
  const connected = useConnectedProviders();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: trackingMutationKey(item.id),
    mutationFn: (variables: TrackingStatusVariables) =>
      runTrackingStatusWrite(queryClient, item, connected, variables),
  });
}
