import { useQuery, useQueryClient } from '@tanstack/react-query';

import { enrichExternalIds } from '@/lib/core/enrich';
import { currentPlatform } from '@/features/log-media/use-log-targets';
import { useLetterboxdUserscript } from '@/lib/providers/letterboxd/userscript-bridge';
import { splitWriteTargets, type WriteCapability } from '@/lib/providers/routing';
import type { ProviderId } from '@/lib/providers/types';
import { appEnv, runCore } from '@/state/env';
import { useConnectedProviders } from '@/state/session';
import type { NormalizedMediaItem } from '@/types/media';

export function useWriteTargetsSplit(
  item: NormalizedMediaItem,
  capability: Extract<WriteCapability, 'watchlist' | 'tracking'>,
): {
  writable: ProviderId[];
  manual: ProviderId[];
  item: NormalizedMediaItem;
} {
  const connected = useConnectedProviders();
  const queryClient = useQueryClient();
  const platform = currentPlatform();
  const letterboxdUserscript = useLetterboxdUserscript('watchlist');

  const { data: enriched = item } = useQuery({
    queryKey: ['write-targets', item.id, item.tmdbTvVariant ?? null, ...connected],
    queryFn: () => runCore(enrichExternalIds(appEnv(queryClient), item, connected)),
  });

  return {
    ...splitWriteTargets(enriched, connected, platform, capability, letterboxdUserscript),
    item: enriched,
  };
}
