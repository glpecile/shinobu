import { useQuery, useQueryClient } from '@tanstack/react-query';

import type { LogMediaVariables } from '@/lib/core/log/fan-out';
import { warmLogPlan } from '@/lib/core/log/plan';
import type { ProviderId } from '@/lib/providers/types';
import { appEnv, runCore } from '@/state/env';
import { useConnectedProviders } from '@/state/session';

type ReconcileVariables = Pick<
  LogMediaVariables,
  'item' | 'episodes' | 'entryEpisodes' | 'entryEpisodeSource' | 'providers'
>;

const logReconcileQueryKeys = {
  warm: (connected: readonly ProviderId[], variables: ReconcileVariables) =>
    ['log-reconcile', connected, variables] as const,
};

/** Best-effort warming of the mutation's provider caches for the displayed episode. */
export function useLogReconcileQuery(variables: ReconcileVariables, enabled: boolean) {
  const queryClient = useQueryClient();
  const connected = useConnectedProviders();
  return useQuery({
    queryKey: logReconcileQueryKeys.warm(connected, variables),
    queryFn: async () => {
      await runCore(warmLogPlan(appEnv(queryClient), variables, connected)).catch(() => {});
      return null;
    },
    enabled,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
